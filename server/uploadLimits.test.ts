import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { inTurn } from './video.ts';
import { buildApp } from './app.ts';
import { household } from './testing.ts';
import { usedText } from '../shared/uploads.ts';
import type { Disk } from './uploadLimits.ts';
import { midnightIn } from './localDay.ts';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(996)]);
const PICTURE = { mediaType: 'image/jpeg', data: JPEG.toString('base64') };
const RECIPE = {
	title: 'Toast',
	servings: 1,
	totalMinutes: 5,
	activeMinutes: 5,
	ingredients: [],
	steps: ['Toast it.'],
	notes: null,
	prepAhead: [],
	proteins: [],
	vegetables: [],
	types: [],
	meal: 'breakfast',
	sourceUrl: null,
};

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'limits-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A household with these limits, and short ways to upload to it. */
function uploader(opts: NonNullable<Parameters<typeof household>[1]> = {}) {
	const h = household([], { photosDir: dir, ...opts });
	const send = async (url: string, type: string, payload: Buffer, method: 'POST' | 'PUT' = 'POST') => {
		const res = await h.app.inject({ method, url, headers: { 'content-type': type }, payload });
		return { status: res.statusCode, body: res.json() };
	};
	return {
		...h,
		photo: (query = '') => send(`/api/photos?width=10&height=10${query}`, 'image/jpeg', JPEG),
		thumb: (id: string) => send(`/api/photos/${id}/thumb`, 'image/jpeg', JPEG, 'PUT'),
		video: (payload = Buffer.alloc(1000)) => send('/api/photos/video', 'video/mp4', payload),
		recipe: (n: number) =>
			h.call('POST', '/api/recipes', { recipe: RECIPE, images: Array(n).fill(PICTURE), cover: null }),
		addTo: (id: string, n: number) =>
			h.call('POST', `/api/recipes/${id}/images`, { images: Array(n).fill(PICTURE), step: null }),
	};
}

describe('a nearly full disk', () => {
	it('refuses photos, thumbnails, videos and recipe pictures, and keeps nothing of them', async () => {
		let free = 500_000;
		const disk: Disk = () => ({ total: 1_000_000, free });
		const u = uploader({ disk });
		const kept = (await u.photo()).body;
		const recipe = (await u.recipe(1)).body;
		const before = readdirSync(dir).sort();
		// 900 bytes short of the 90%: not enough for 1,000 more.
		free = 100_900;
		for (const res of [
			await u.photo(),
			await u.thumb(kept.id),
			await u.video(),
			await u.recipe(1),
			await u.addTo(recipe.id, 1),
		]) {
			expect(res.status).toBe(413);
			expect(res.body.error).toMatch(/storage is full/);
		}
		expect(readdirSync(dir).sort()).toEqual(before);
		// A recipe without pictures still saves.
		expect((await u.recipe(0)).status).toBe(201);
		// Room again.
		free = 500_000;
		expect((await u.photo()).status).toBe(201);
	});
});

describe("a household's space", () => {
	it('counts photos, thumbnails and recipe pictures, refuses past the limit, and makes room when some go', async () => {
		const u = uploader({ uploadLimits: { householdBytes: 4500 } });
		const used = async () => (await u.call('GET', '/api/uploads')).body;
		expect(await used()).toEqual({ used: 0, limit: 4500 });
		const p = (await u.photo()).body;
		await u.thumb(p.id);
		// Sent again, a thumbnail takes the first one's place.
		await u.thumb(p.id);
		expect((await used()).used).toBe(2000);
		const recipe = (await u.recipe(1)).body;
		await u.addTo(recipe.id, 1);
		expect((await used()).used).toBe(4000);
		for (const res of [await u.photo(), await u.video(), await u.recipe(1), await u.addTo(recipe.id, 1)]) {
			expect(res.status).toBe(413);
			expect(res.body.error).toMatch(/photo space is full/);
		}
		await u.call('DELETE', `/api/photos/${p.id}`);
		expect((await used()).used).toBe(2000);
		expect((await u.photo()).status).toBe(201);
		await u.call('DELETE', `/api/recipes/${recipe.id}/images/${recipe.images[0].id}`);
		expect((await used()).used).toBe(2000);
		await u.call('DELETE', `/api/recipes/${recipe.id}`);
		expect((await used()).used).toBe(1000);
		// The same when counted from the disk by a server that's just started.
		expect((await uploader().call('GET', '/api/uploads')).body.used).toBe(1000);
	});

	it('is said in words', () => {
		expect(usedText({ used: 310 * 1024 ** 2, limit: 5 * 1024 ** 3 })).toBe('310 MB of 5 GB used');
		expect(usedText({ used: 2.1 * 1024 ** 3, limit: 5 * 1024 ** 3 })).toBe('2.1 GB of 5 GB used');
	});
});

describe('videos', () => {
	it('refuses one too big, however it was sent, and keeps nothing of it', async () => {
		const u = uploader({ uploadLimits: { videoBytes: 1000 } });
		const res = await u.video(Buffer.alloc(1001));
		expect(res.status).toBe(413);
		expect(res.body.error).toMatch(/too big/);
		// Without saying how big it is: cut off, so there may be no answer to read.
		const streamed = await u.app
			.inject({
				method: 'POST',
				url: '/api/photos/video',
				headers: { 'content-type': 'video/mp4' },
				payload: Readable.from([Buffer.alloc(600), Buffer.alloc(600)]),
			})
			.catch(() => null);
		expect(streamed?.statusCode).not.toBe(201);
		// Cleaned up once the cut-off is noticed, which can be after the caller has gone.
		await vi.waitFor(() => expect(readdirSync(dir)).toEqual([]), 5000);
		// And its place in the line isn't kept.
		expect((await u.video()).status).toBe(201);
		await inTurn(async () => {});
		expect(readdirSync(dir)).toEqual([]);
	});

	it('only so many of a household wait to be converted at once', async () => {
		const u = uploader({ uploadLimits: { videosWaiting: 2 } });
		// Held up behind another household's.
		let done = () => {};
		const other = inTurn(() => new Promise((r) => (done = r)));
		expect((await u.video()).status).toBe(201);
		expect((await u.video()).status).toBe(201);
		const third = await u.video();
		expect(third.status).toBe(429);
		expect(third.body.error).toMatch(/still being converted/);
		// Photos aren't held up.
		expect((await u.photo()).status).toBe(201);
		done();
		await other;
		await inTurn(async () => {});
		expect((await u.video()).status).toBe(201);
		await inTurn(async () => {});
	});
});

describe('a day', () => {
	it('takes so many pictures and videos, deleted ones too, and starts afresh at midnight', async () => {
		const u = uploader({ uploadLimits: { perDay: { picture: 3, video: 1 } } });
		const p = (await u.photo()).body;
		const recipe = (await u.recipe(1)).body;
		// Two more would be one too many: neither is added.
		expect((await u.addTo(recipe.id, 2)).status).toBe(429);
		expect((await u.addTo(recipe.id, 1)).status).toBe(200);
		await u.call('DELETE', `/api/photos/${p.id}`);
		for (const res of [await u.photo(), await u.photo('&flyer=true'), await u.recipe(1), await u.addTo(recipe.id, 1)]) {
			expect(res.status).toBe(429);
			expect(res.body.error).toMatch(/photos for one day/);
		}
		// Videos have a count of their own, and a recipe without pictures isn't one.
		expect((await u.video()).status).toBe(201);
		await inTurn(async () => {});
		expect((await u.video()).body.error).toMatch(/videos for one day/);
		expect((await u.recipe(0)).status).toBe(201);
		// A server that's started again still knows.
		const again = buildApp(u.db, { photosDir: dir, uploadLimits: { perDay: { picture: 3, video: 1 } } });
		const send = () =>
			again.inject({
				method: 'POST',
				url: '/api/photos?width=10&height=10',
				headers: { 'content-type': 'image/jpeg' },
				payload: JPEG,
			});
		expect((await send()).statusCode).toBe(429);
		// Yesterday's (no time zone sent: UTC's day) don't count; those two days old are forgotten.
		u.db.prepare('UPDATE uploads SET at = ?').run(new Date(Date.parse(midnightIn('UTC')) - 1).toISOString());
		expect((await send()).statusCode).toBe(201);
		u.db.prepare('UPDATE uploads SET at = ?').run(new Date(Date.now() - 2 * 86_400_000 - 1).toISOString());
		expect((await send()).statusCode).toBe(201);
		expect(u.db.prepare('SELECT COUNT(*) AS n FROM uploads').get()).toEqual({ n: 1 });
	});
});

describe('a recipe', () => {
	it('has so many pictures at most, and room again when one is taken out', async () => {
		const u = uploader({ uploadLimits: { recipePictures: 3 } });
		const r = (await u.recipe(2)).body;
		const tooMany = await u.addTo(r.id, 2);
		expect(tooMany.status).toBe(413);
		expect(tooMany.body.error).toMatch(/3 pictures at most/);
		expect((await u.addTo(r.id, 1)).status).toBe(200);
		expect((await u.addTo(r.id, 1)).status).toBe(413);
		await u.call('DELETE', `/api/recipes/${r.id}/images/${r.images[0].id}`);
		expect((await u.addTo(r.id, 1)).status).toBe(200);
		// Another recipe has its own.
		expect((await u.recipe(3)).status).toBe(201);
	});
});
