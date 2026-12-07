import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	statSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { join } from 'node:path';
import type { DB } from './db.ts';
import { noneOrMember, schemaOf } from './schemas.ts';
import { PhotoPatch, PhotosDelete, PhotosInSlideshow, PhotoUpload, VideoUpload, type Photo } from '../shared/photos.ts';
import type { z } from 'zod';
import { convertVideo, inTurn } from './video.ts';
import { VIDEO_TOO_BIG } from '../shared/uploads.ts';
import type { Uploads } from './uploadLimits.ts';
import { todayOf } from './localDay.ts';

// The photo album. Browsers resize photos before uploading (2560px on the long side, plus a small
// thumbnail), so the server only stores JPEGs: data/photos/<id>.jpg and <id>.thumb.jpg.
// Videos arrive as the phone recorded them (<id>.upload) and are converted here, one at a time, to
// <id>.mp4 and a <id>.thumb.jpg frame (see video.ts); until then they're listed as not ready.

interface PhotoRow {
	id: string;
	width: number;
	height: number;
	taken_at: string | null;
	member_id: string | null;
	source: Photo['source'];
	in_slideshow: number;
	has_thumb: number;
	created_at: string;
	kind: 'photo' | 'video';
	seconds: number | null;
	ready: number;
}

const MAX_BYTES = 20 * 1024 * 1024;
const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** How far along each video being converted is, 0 to 1 (by id). */
const converting = new Map<string, number>();

const toPhoto = (r: PhotoRow): Photo => ({
	id: r.id,
	width: r.width,
	height: r.height,
	takenAt: r.taken_at,
	memberId: r.member_id,
	source: r.source,
	inSlideshow: r.in_slideshow === 1,
	createdAt: r.created_at,
	kind: r.kind,
	seconds: r.seconds,
	ready: r.ready === 1,
	// While converting: how far along (0 waiting its turn, up to 1).
	progress: r.ready === 1 ? null : (converting.get(r.id) ?? 0),
	url: `/api/photos/${r.id}/${r.kind === 'video' ? 'video' : 'full'}`,
	thumbUrl: `/api/photos/${r.id}/${r.has_thumb || r.kind === 'video' ? 'thumb' : 'full'}`,
});

export function registerPhotos(app: FastifyInstance, db: DB, dir: string, uploads: Uploads) {
	mkdirSync(dir, { recursive: true });
	const file = (id: string, thumb = false) => join(dir, `${id}${thumb ? '.thumb' : ''}.jpg`);
	const video = (id: string) => join(dir, `${id}.mp4`);
	const upload = (id: string) => join(dir, `${id}.upload`);
	const get = (id: string) => db.prepare('SELECT * FROM photos WHERE id = ?').get(id) as PhotoRow | undefined;

	// Photos arrive as the raw JPEG in the request body.
	app.addContentTypeParser('image/jpeg', { parseAs: 'buffer', bodyLimit: MAX_BYTES }, (_req, body, done) =>
		done(null, body),
	);

	// Videos arrive as the file itself, streamed to disk rather than held in memory.
	app.addContentTypeParser(/^video\//, (_req, body, done) => done(null, body));
	app.addContentTypeParser('application/octet-stream', (_req, body, done) => done(null, body));

	// Closing (the server's stopping, or the home's deleted): its videos are left as they are, for next time.
	const closing = new AbortController();
	// Before the server waits for what's running.
	app.addHook('preClose', async () => closing.abort());

	/** Videos on their way up now. */
	let coming = 0;
	const waiting = () =>
		coming +
		(db.prepare(`SELECT COUNT(*) AS n FROM photos WHERE kind = 'video' AND ready = 0`).get() as { n: number }).n;

	// Converting, one video at a time across the whole server (it's heavy work).
	function convertLater(id: string) {
		void inTurn(async () => {
			// Closed, or deleted while it waited.
			if (closing.signal.aborted || !get(id)) return;
			try {
				converting.set(id, 0);
				const meta = await convertVideo(
					upload(id),
					video(id),
					file(id, true),
					(f) => converting.set(id, f),
					closing.signal,
				);
				if (closing.signal.aborted) return;
				db.prepare('UPDATE photos SET width = ?, height = ?, seconds = ?, has_thumb = 1, ready = 1 WHERE id = ?').run(
					meta.width,
					meta.height,
					Math.round(meta.seconds * 10) / 10,
					id,
				);
			} catch (err) {
				if (closing.signal.aborted) return;
				app.log.warn({ err, id }, "couldn't convert a video; it's removed");
				removePhoto(id);
			} finally {
				converting.delete(id);
				uploads.changed();
				if (!closing.signal.aborted) {
					rmSync(upload(id), { force: true });
					// Deleted while it converted: what was made of it goes too.
					if (!get(id)) for (const path of [video(id), file(id, true)]) rmSync(path, { force: true });
				}
			}
		});
	}
	// A recording cut off while it was coming up was never listed: it goes.
	for (const name of readdirSync(dir))
		if (name.endsWith('.upload') && !get(name.slice(0, -'.upload'.length))) rmSync(join(dir, name), { force: true });
	// Ones still waiting when the server last stopped: carry on (or drop them if the upload is gone).
	for (const r of db.prepare(`SELECT id FROM photos WHERE kind = 'video' AND ready = 0`).all() as { id: string }[]) {
		if (existsSync(upload(r.id))) convertLater(r.id);
		else removePhoto(r.id);
	}

	// Newest first (by when they were taken, else added). Flyers stay with their events.
	app.get('/api/photos', async (): Promise<Photo[]> =>
		(
			db
				.prepare('SELECT * FROM photos WHERE flyer = 0 ORDER BY COALESCE(taken_at, created_at) DESC')
				.all() as PhotoRow[]
		).map(toPhoto),
	);

	// A flyer (from Snap it) is kept for the events read from it; once none are left, it goes.
	function sweepFlyers() {
		const gone = db
			.prepare(
				`SELECT id FROM photos WHERE flyer = 1 AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')
      AND id NOT IN (SELECT photo_id FROM events WHERE photo_id IS NOT NULL)
      AND id NOT IN (SELECT photo_id FROM event_flyers)`,
			)
			.all() as { id: string }[];
		for (const r of gone) removePhoto(r.id);
	}
	sweepFlyers();
	const sweeping = setInterval(sweepFlyers, 6 * 3_600_000);
	sweeping.unref();
	// A home that's closed (deleted, or the server stopping) has its database shut: stop sweeping it.
	app.addHook('onClose', async () => clearInterval(sweeping));

	// flyer: a photo of a flyer, kept for its events but not shown in the album or screen saver.
	app.post<{ Querystring: z.infer<typeof PhotoUpload> }>(
		'/api/photos',
		{ bodyLimit: MAX_BYTES, schema: { querystring: schemaOf(PhotoUpload) } },
		async (req, reply) => {
			const body = req.body as Buffer;
			if (!Buffer.isBuffer(body) || !isJpeg(body))
				return reply.code(415).send({ error: 'Photos are uploaded as JPEG' });
			const { memberId } = req.query;
			if (!noneOrMember(db, memberId)) return reply.code(400).send({ error: 'Unknown member' });
			const takenAt =
				req.query.takenAt && !Number.isNaN(Date.parse(req.query.takenAt))
					? new Date(req.query.takenAt).toISOString()
					: null;
			const refused = uploads.enough('picture', todayOf(req)) ?? uploads.noRoom(body.length);
			if (refused) return reply.code(refused.status).send({ error: refused.error, premium: refused.premium });
			const id = randomUUID();
			writeFileSync(file(id), body);
			uploads.added(body.length);
			uploads.count('picture');
			// New photos go into the screen saver unless the upload says otherwise.
			const flyer = req.query.flyer === true;
			db.prepare(
				'INSERT INTO photos (id, width, height, taken_at, member_id, in_slideshow, flyer) VALUES (?, ?, ?, ?, ?, ?, ?)',
			).run(
				id,
				req.query.width,
				req.query.height,
				takenAt,
				memberId ?? null,
				flyer || req.query.inSlideshow === false ? 0 : 1,
				flyer ? 1 : 0,
			);
			reply.code(201);
			return toPhoto(get(id)!);
		},
	);

	// A video, as recorded. It's listed straight away (not ready) and converted in the background.
	app.post<{ Querystring: z.infer<typeof VideoUpload> }>(
		'/api/photos/video',
		{ schema: { querystring: schemaOf(VideoUpload) } },
		async (req, reply) => {
			const { memberId } = req.query;
			if (!noneOrMember(db, memberId)) return reply.code(400).send({ error: 'Unknown member' });
			// As big as it says it is (or as big as one may be, when it doesn't), before any of it is written.
			const size = Number(req.headers['content-length']) || uploads.limits.videoBytes;
			if (size > uploads.limits.videoBytes) return reply.code(413).send({ error: VIDEO_TOO_BIG });
			if (waiting() >= uploads.limits.videosWaiting)
				return reply.code(429).send({
					error: `${uploads.limits.videosWaiting} videos are still being converted. Try this one again when they're done.`,
				});
			const refused = uploads.enough('video', todayOf(req)) ?? uploads.noRoom(size, 'video');
			if (refused) return reply.code(refused.status).send({ error: refused.error, premium: refused.premium });
			const letGo = uploads.hold(size);
			coming++;
			const id = randomUUID();
			let bytes = 0;
			const out = createWriteStream(upload(id));
			const closed = new Promise<void>((resolve) => out.once('close', resolve));
			try {
				await pipeline(
					req.body as Readable,
					async function* (chunks) {
						for await (const chunk of chunks) {
							bytes += chunk.length;
							if (bytes > size) throw new Error('too big');
							yield chunk;
						}
					},
					out,
				);
			} catch (err) {
				// Once it's closed: a file still being opened would be made after it was deleted.
				out.destroy();
				await closed;
				rmSync(upload(id), { force: true });
				if (bytes > size) return reply.code(413).send({ error: VIDEO_TOO_BIG });
				throw err;
			} finally {
				letGo();
				coming--;
			}
			if (!bytes) return reply.code(400).send({ error: 'The video was empty' });
			const takenAt =
				req.query.takenAt && !Number.isNaN(Date.parse(req.query.takenAt))
					? new Date(req.query.takenAt).toISOString()
					: null;
			db.prepare(
				`INSERT INTO photos (id, width, height, taken_at, member_id, in_slideshow, kind, ready) VALUES (?, 1, 1, ?, ?, ?, 'video', 0)`,
			).run(id, takenAt, memberId ?? null, req.query.inSlideshow === false ? 0 : 1);
			uploads.count('video');
			convertLater(id);
			reply.code(201);
			return toPhoto(get(id)!);
		},
	);

	// A video, in pieces as the player asks for them (Safari won't play one sent any other way).
	app.get<{ Params: { id: string } }>('/api/photos/:id/video', async (req, reply) => {
		const path = video(req.params.id);
		if (!/^[0-9a-f-]{36}$/.test(req.params.id) || !existsSync(path))
			return reply.code(404).send({ error: 'Video not found' });
		const size = statSync(path).size;
		reply
			.header('content-type', 'video/mp4')
			.header('accept-ranges', 'bytes')
			.header('cache-control', 'public, max-age=31536000, immutable');
		const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
		if (!range || (!range[1] && !range[2])) return reply.header('content-length', size).send(createReadStream(path));
		// "bytes=500-" (from 500 on), "bytes=500-999", or "bytes=-500" (the last 500).
		const start = range[1] ? +range[1] : Math.max(0, size - +range[2]);
		const end = range[1] && range[2] ? Math.min(+range[2], size - 1) : size - 1;
		if (start > end || start >= size) return reply.code(416).header('content-range', `bytes */${size}`).send();
		return reply
			.code(206)
			.header('content-range', `bytes ${start}-${end}/${size}`)
			.header('content-length', end - start + 1)
			.send(createReadStream(path, { start, end }));
	});

	// The small version for the album grid, sent right after the photo.
	app.put<{ Params: { id: string } }>('/api/photos/:id/thumb', { bodyLimit: MAX_BYTES }, async (req, reply) => {
		const body = req.body as Buffer;
		if (!get(req.params.id)) return reply.code(404).send({ error: 'Photo not found' });
		if (!Buffer.isBuffer(body) || !isJpeg(body)) return reply.code(415).send({ error: 'Thumbnails are JPEG' });
		const refused = uploads.noRoom(body.length);
		if (refused) return reply.code(refused.status).send({ error: refused.error, premium: refused.premium });
		const before = statSync(file(req.params.id, true), { throwIfNoEntry: false })?.size ?? 0;
		writeFileSync(file(req.params.id, true), body);
		uploads.added(body.length - before);
		db.prepare('UPDATE photos SET has_thumb = 1 WHERE id = ?').run(req.params.id);
		return toPhoto(get(req.params.id)!);
	});

	for (const size of ['full', 'thumb'] as const) {
		app.get<{ Params: { id: string } }>(`/api/photos/:id/${size}`, async (req, reply) => {
			const path = file(req.params.id, size === 'thumb');
			if (!/^[0-9a-f-]{36}$/.test(req.params.id) || !existsSync(path))
				return reply.code(404).send({ error: 'Photo not found' });
			// A photo's file never changes (ids are new for each upload), so browsers can keep it.
			return reply
				.header('content-type', 'image/jpeg')
				.header('cache-control', 'public, max-age=31536000, immutable')
				.send(createReadStream(path));
		});
	}

	app.patch<{ Params: { id: string }; Body: PhotoPatch }>(
		'/api/photos/:id',
		{ schema: { body: schemaOf(PhotoPatch, { minProperties: 1 }) } },
		async (req, reply) => {
			const row = get(req.params.id);
			if (!row) return reply.code(404).send({ error: 'Photo not found' });
			const memberId = req.body.memberId === undefined ? row.member_id : req.body.memberId;
			if (!noneOrMember(db, memberId)) return reply.code(400).send({ error: 'Unknown member' });
			db.prepare('UPDATE photos SET in_slideshow = ?, member_id = ? WHERE id = ?').run(
				req.body.inSlideshow === undefined ? row.in_slideshow : req.body.inSlideshow ? 1 : 0,
				memberId,
				row.id,
			);
			return toPhoto(get(row.id)!);
		},
	);

	/** Removes a photo and its files; false if there was no such photo. */
	function removePhoto(id: string) {
		const res = db.prepare('DELETE FROM photos WHERE id = ?').run(id);
		if (!res.changes) return false;
		uploads.changed();
		for (const path of [file(id), file(id, true), video(id), upload(id)]) {
			try {
				unlinkSync(path);
			} catch {
				// Already gone (or never there).
			}
		}
		return true;
	}

	app.delete<{ Params: { id: string } }>('/api/photos/:id', async (req, reply) => {
		if (!removePhoto(req.params.id)) return reply.code(404).send({ error: 'Photo not found' });
		return reply.code(204).send();
	});

	// Several at once, for the album's Select mode: in or out of the screen saver, or deleted.
	app.post<{ Body: z.infer<typeof PhotosInSlideshow> }>(
		'/api/photos/slideshow',
		{ schema: { body: schemaOf(PhotosInSlideshow) } },
		async (req) => {
			db.prepare('UPDATE photos SET in_slideshow = ? WHERE id IN (SELECT value FROM json_each(?))').run(
				req.body.inSlideshow ? 1 : 0,
				JSON.stringify(req.body.ids),
			);
			return { changed: req.body.ids.length };
		},
	);
	app.post<{ Body: z.infer<typeof PhotosDelete> }>(
		'/api/photos/delete',
		{ schema: { body: schemaOf(PhotosDelete) } },
		async (req) => ({ deleted: req.body.ids.filter(removePhoto).length }),
	);
}
