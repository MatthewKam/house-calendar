import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';
import { containerOf, convertVideo, inTurn, readInfo } from './video.ts';

const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;
let dir: string;
let sample: Buffer;

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), 'videos-'));
	// A 50-second test pattern, 640x360, with sound: longer than the 45 seconds kept.
	const src = join(dir, 'sample.mov');
	execFileSync(ffmpeg, [
		'-hide_banner',
		'-loglevel',
		'error',
		'-f',
		'lavfi',
		'-i',
		'testsrc=size=640x360:rate=10:duration=50',
		'-f',
		'lavfi',
		'-i',
		'sine=duration=50',
		'-c:v',
		'libx264',
		'-preset',
		'ultrafast',
		'-c:a',
		'aac',
		'-shortest',
		src,
	]);
	sample = readFileSync(src);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('readInfo', () => {
	it("reads a video's size and length from ffmpeg's description", () => {
		expect(
			readInfo(
				'  Duration: 00:01:02.50, start: 0\n  Stream #0:0: Video: h264 (High), yuv420p, 1080x1920 [SAR 1:1], 30 fps',
			),
		).toEqual({ width: 1080, height: 1920, seconds: 62.5 });
		expect(readInfo('not a video')).toBeNull();
	});
});

describe('convertVideo', () => {
	it('reports how far along it is as it converts', async () => {
		const seen: number[] = [];
		const src = join(dir, 'sample.mov');
		const meta = await convertVideo(src, join(dir, 'out.mp4'), join(dir, 'out.jpg'), (f) => seen.push(f));
		expect(meta).toMatchObject({ width: 640, height: 360 });
		expect(seen.some((f) => f > 0 && f < 1)).toBe(true);
		expect(seen).toEqual([...seen].sort((a, b) => a - b));
	}, 60_000);
});

describe('taking turns', () => {
	it('converts one at a time, whoever they belong to, and carries on after one fails', async () => {
		const seen: string[] = [];
		const job =
			(name: string, fails = false) =>
			async () => {
				seen.push(`${name} starts`);
				await new Promise((r) => setTimeout(r, 10));
				seen.push(`${name} ends`);
				if (fails) throw new Error('no good');
			};
		await Promise.all([inTurn(job('a')), inTurn(job('b', true)), inTurn(job('c'))]);
		expect(seen).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
	});

	it('leaves a video waiting when the server stops, and converts it when it starts again', async () => {
		const photos = join(dir, 'restart');
		const db = openDb(':memory:');
		const app = buildApp(db, { photosDir: photos });
		const added = (
			await app.inject({
				method: 'POST',
				url: '/api/photos/video',
				headers: { 'content-type': 'video/quicktime' },
				payload: sample,
			})
		).json();
		await app.close();
		await inTurn(async () => {});
		expect(existsSync(join(photos, `${added.id}.upload`))).toBe(true);
		// One that was cut off on its way up.
		writeFileSync(join(photos, 'cut-off.upload'), 'half');
		const again = buildApp(db, { photosDir: photos });
		expect(existsSync(join(photos, 'cut-off.upload'))).toBe(false);
		await inTurn(async () => {});
		expect((await again.inject({ url: '/api/photos' })).json()).toMatchObject([{ id: added.id, ready: true }]);
	}, 60_000);

	it('keeps nothing of a video deleted while it converts', async () => {
		const photos = join(dir, 'deleted');
		const app = buildApp(openDb(':memory:'), { photosDir: photos });
		const added = (
			await app.inject({
				method: 'POST',
				url: '/api/photos/video',
				headers: { 'content-type': 'video/quicktime' },
				payload: sample,
			})
		).json();
		for (let i = 0; i < 200 && !existsSync(join(photos, `${added.id}.mp4`)); i++)
			await new Promise((r) => setTimeout(r, 10));
		await app.inject({ method: 'DELETE', url: `/api/photos/${added.id}` });
		await inTurn(async () => {});
		expect(readdirSync(photos)).toEqual([]);
	}, 60_000);
});

describe('what counts as a video', () => {
	it('takes .mov, .mp4 and WebM, and refuses a playlist pretending to be one', async () => {
		const mov = join(dir, 'kind.mov');
		writeFileSync(mov, sample);
		expect(await containerOf(mov)).toBe('mov');
		const webm = join(dir, 'kind.webm');
		writeFileSync(webm, Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0, 0, 0, 0, 0]));
		expect(await containerOf(webm)).toBe('matroska');

		// An HLS playlist naming a file on the server: ffmpeg must never be pointed at it.
		const secret = join(dir, 'secret.txt');
		writeFileSync(secret, 'SECRET_KEY=hunter2');
		const playlist = join(dir, 'evil.mp4');
		writeFileSync(playlist, `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:1.0,\nfile://${secret}\n#EXT-X-ENDLIST\n`);
		expect(await containerOf(playlist)).toBeNull();
		await expect(convertVideo(playlist, join(dir, 'evil-out.mp4'), join(dir, 'evil.jpg'))).rejects.toThrow(
			"That isn't a video",
		);
		expect(existsSync(join(dir, 'evil-out.mp4'))).toBe(false);
	});
});

describe('videos in the album', () => {
	it('converts an upload in the background: 45 seconds at most, sound kept, streamable in pieces', async () => {
		const photos = join(dir, 'album');
		const app = buildApp(openDb(':memory:'), { photosDir: photos });
		const res = await app.inject({
			method: 'POST',
			url: '/api/photos/video?inSlideshow=true',
			headers: { 'content-type': 'video/quicktime' },
			payload: sample,
		});
		expect(res.statusCode).toBe(201);
		const added = res.json();
		expect(added).toMatchObject({ kind: 'video', ready: false, url: `/api/photos/${added.id}/video` });
		expect(added.progress).toBe(0);
		// Wait for the conversion, noting how far along it said it was.
		let video = added;
		const seen: number[] = [];
		for (let i = 0; i < 600 && !video.ready; i++) {
			await new Promise((r) => setTimeout(r, 50));
			video = (await app.inject({ url: '/api/photos' })).json().find((p: { id: string }) => p.id === added.id);
			if (!video.ready) seen.push(video.progress);
		}
		expect(video).toMatchObject({ ready: true, width: 640, height: 360, inSlideshow: true, progress: null });
		// It only ever went up.
		expect(seen).toEqual([...seen].sort((a, b) => a - b));
		expect(video.seconds).toBeGreaterThan(44);
		expect(video.seconds).toBeLessThanOrEqual(45.1);
		// The recording is gone once converted; the .mp4 and its thumbnail stay.
		expect(readdirSync(photos).sort()).toEqual([`${added.id}.mp4`, `${added.id}.thumb.jpg`]);
		const part = await app.inject({ url: video.url, headers: { range: 'bytes=0-99' } });
		expect(part.statusCode).toBe(206);
		expect(part.headers['content-range']).toMatch(/^bytes 0-99\/\d+$/);
		expect(part.rawPayload.length).toBe(100);
		expect((await app.inject({ url: video.thumbUrl })).headers['content-type']).toBe('image/jpeg');
		// Its sound kept (the app plays it muted for now).
		const described = (() => {
			try {
				execFileSync(ffmpeg, ['-hide_banner', '-i', join(photos, `${added.id}.mp4`)], { stdio: 'pipe' });
				return '';
			} catch (e) {
				return String((e as { stderr: Buffer }).stderr);
			}
		})();
		expect(described).toMatch(/Audio: aac/);
		await app.inject({ method: 'DELETE', url: `/api/photos/${added.id}` });
		expect(existsSync(join(photos, `${added.id}.mp4`))).toBe(false);
	}, 60_000);

	it("removes a video that can't be converted", async () => {
		const app = buildApp(openDb(':memory:'), { photosDir: join(dir, 'bad') });
		const added = (
			await app.inject({
				method: 'POST',
				url: '/api/photos/video',
				headers: { 'content-type': 'video/mp4' },
				payload: Buffer.from('not a video'),
			})
		).json();
		let list = [added];
		for (let i = 0; i < 100 && list.length; i++) {
			await new Promise((r) => setTimeout(r, 100));
			list = (await app.inject({ url: '/api/photos' })).json();
		}
		expect(list).toEqual([]);
	}, 20_000);
});
