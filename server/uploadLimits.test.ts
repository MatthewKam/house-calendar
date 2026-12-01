import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { household } from './testing.ts';
import type { Disk } from './uploadLimits.ts';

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
