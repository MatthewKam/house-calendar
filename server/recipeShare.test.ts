import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { household } from './testing.ts';
import type { RecipeFields } from '../shared/recipes.ts';

const SOUP: RecipeFields = {
	title: 'Soup',
	servings: 4,
	totalMinutes: 30,
	activeMinutes: 10,
	ingredients: [{ group: null, amount: 1, unit: null, item: 'onion' }],
	steps: ['Chop.', 'Simmer.'],
	notes: 'Salt at the end.',
	prepAhead: [],
	proteins: [],
	vegetables: [],
	types: [],
	meal: 'dinner',
	sourceUrl: null,
};
const PICTURE = { mediaType: 'image/jpeg' as const, data: Buffer.from('a jpeg').toString('base64') };
const HOUR = 3_600_000;

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function setup() {
	dir = mkdtempSync(join(tmpdir(), 'share-'));
	mkdirSync(join(dir, 'recipes'));
	const h = household([{ id: 'mom', name: 'Mom', color: '#ff0000' }], { photosDir: dir });
	let viewer: object | undefined = { role: 'guardian', memberId: 'mom', parent: true, holder: true, actor: 'mom' };
	h.app.addHook('onRequest', async (req) => {
		req.raw.viewer = viewer && ({ guardians: [], stillParent() {}, ...viewer } as never);
	});
	/** A recipe with a main photo, another of the dish, and one for its first step. */
	async function recipe() {
		const made = (await h.call('POST', '/api/recipes', { recipe: SOUP, images: [PICTURE, PICTURE, PICTURE], cover: 0 }))
			.body;
		const [, other, step] = made.images.map((i: { id: string }) => i.id);
		h.db.prepare('UPDATE recipe_images SET step = 0 WHERE id = ?').run(step);
		return { id: made.id as string, other: other as string, step: step as string };
	}
	/** Moves a link's or a cooking's end, as if time had passed. */
	const ends = (table: 'recipe_shares' | 'cook_rooms', at: number) =>
		h.db.prepare(`UPDATE ${table} SET until = ?`).run(at);
	return { ...h, recipe, ends, as: (v: object | undefined) => (viewer = v) };
}

describe('a recipe’s read-only link', () => {
	it('shows the recipe for a week, with its main photo and step photos only, and the same link till then', async () => {
		const { app, call, recipe, as } = setup();
		const r = await recipe();
		expect((await call('GET', `/api/recipes/${r.id}/share`)).body).toEqual({ share: null });

		const made = await call('POST', `/api/recipes/${r.id}/share`);
		expect(made.status).toBe(201);
		const { secret, until } = made.body.share;
		expect(secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(until - Date.now()).toBeGreaterThan(167.9 * HOUR);
		expect(until - Date.now()).toBeLessThanOrEqual(168 * HOUR);
		// Sent again: the same link, its time not pushed back.
		expect((await call('POST', `/api/recipes/${r.id}/share`)).body.share).toEqual({ secret, until });

		// Anyone with it, not signed in.
		as(undefined);
		const opened = (await call('GET', `/api/share/${secret}`)).body;
		expect(opened).toMatchObject({
			recipe: { title: 'Soup', steps: ['Chop.', 'Simmer.'], notes: 'Salt at the end.' },
			until,
			cooking: false,
		});
		expect(opened.recipe.images).toEqual([
			{ url: expect.stringMatching(/^images\//), step: null },
			{ url: `images/${r.step}`, step: 0 },
		]);
		expect(opened.recipe.coverUrl).toBe(opened.recipe.images[0].url);
		// Nothing of the family's: who rated it, notes from cooking it, when it was cooked.
		expect(Object.keys(opened.recipe)).not.toEqual(expect.arrayContaining(['ratings']));
		expect(opened.recipe).not.toHaveProperty('cooked');
		expect(opened.recipe).not.toHaveProperty('rating');
		const photo = (id: string) => app.inject({ url: `/api/share/${secret}/images/${id}` });
		expect((await photo(opened.recipe.coverUrl.slice(7))).statusCode).toBe(200);
		expect((await photo(r.step)).statusCode).toBe(200);
		expect((await photo(r.other)).statusCode).toBe(404);
		expect((await call('GET', `/api/share/${'x'.repeat(32)}`)).status).toBe(404);
	});

	it('is a grown-up’s to send or stop', async () => {
		const { call, recipe, as } = setup();
		const r = await recipe();
		as({ role: 'kid', memberId: null, parent: false, holder: false, actor: null });
		expect((await call('POST', `/api/recipes/${r.id}/share`)).status).toBe(403);
		as({ role: 'guardian', memberId: 'mom', parent: true, holder: true, actor: 'mom' });
		const { secret } = (await call('POST', `/api/recipes/${r.id}/share`)).body.share;
		as({ role: 'kid', memberId: null, parent: false, holder: false, actor: null });
		expect((await call('DELETE', `/api/recipes/${r.id}/share`)).status).toBe(403);
		as({ role: 'guardian', memberId: 'mom', parent: true, holder: true, actor: 'mom' });
		expect((await call('DELETE', `/api/recipes/${r.id}/share`)).status).toBe(204);
		expect((await call('GET', `/api/share/${secret}`)).status).toBe(404);
	});

	it('ends after a week, and a new one is made after', async () => {
		const { call, recipe, ends } = setup();
		const r = await recipe();
		const { secret } = (await call('POST', `/api/recipes/${r.id}/share`)).body.share;
		ends('recipe_shares', Date.now() - 1);
		expect((await call('GET', `/api/share/${secret}`)).status).toBe(404);
		expect((await call('GET', `/api/recipes/${r.id}/share`)).body).toEqual({ share: null });
		const next = await call('POST', `/api/recipes/${r.id}/share`);
		expect(next.status).toBe(201);
		expect(next.body.share.secret).not.toBe(secret);
	});

	it('lets in whoever has the cooking’s code, and keeps showing while the cooking lasts', async () => {
		const { call, recipe, ends, as } = setup();
		const r = await recipe();
		const { secret } = (await call('POST', `/api/recipes/${r.id}/share`)).body.share;

		// No cooking going on: no code works.
		as(undefined);
		expect((await call('POST', `/api/share/${secret}/join`, { code: '123456' })).status).toBe(403);

		as({ role: 'guardian', memberId: 'mom', parent: true, holder: true, actor: 'mom' });
		const room = (await call('POST', `/api/recipes/${r.id}/cook`)).body.room;
		as(undefined);
		expect((await call('GET', `/api/share/${secret}`)).body.cooking).toBe(true);
		const wrongCode = room.code === '000000' ? '000001' : '000000';
		expect((await call('POST', `/api/share/${secret}/join`, { code: wrongCode })).status).toBe(403);
		expect((await call('POST', `/api/share/${secret}/join`, { code: '12 34' })).status).toBe(400);
		const joined = await call('POST', `/api/share/${secret}/join`, { code: room.code });
		expect(joined.body).toEqual({ cook: room.secret });
		expect((await call('GET', `/api/cook/${joined.body.cook}`)).body.recipe.title).toBe('Soup');

		// The link's own week is up, but the cooking goes on: it still shows, until the cooking ends.
		ends('recipe_shares', Date.now() - 1);
		const still = await call('GET', `/api/share/${secret}`);
		expect(still.status).toBe(200);
		expect(still.body.until).toBe(room.until);
		ends('cook_rooms', Date.now() - 1);
		expect((await call('GET', `/api/share/${secret}`)).status).toBe(404);
		expect((await call('POST', `/api/share/${secret}/join`, { code: room.code })).status).toBe(404);
	});

	it('opens a cooking link from before the codes as the recipe’s read-only link', async () => {
		const { call, recipe, ends, as } = setup();
		const r = await recipe();
		const room = (await call('POST', `/api/recipes/${r.id}/cook`)).body.room;
		as(undefined);
		const moved = (await call('GET', `/api/cook/${room.secret}/share`)).body.share;
		expect(moved.secret).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect((await call('GET', `/api/share/${moved.secret}`)).body.recipe.title).toBe('Soup');
		// The same link each time.
		expect((await call('GET', `/api/cook/${room.secret}/share`)).body.share.secret).toBe(moved.secret);
		ends('cook_rooms', Date.now() - 1);
		expect((await call('GET', `/api/cook/${room.secret}/share`)).status).toBe(404);
	});

	it('stops taking codes after too many wrong ones', async () => {
		dir = mkdtempSync(join(tmpdir(), 'share-'));
		mkdirSync(join(dir, 'recipes'));
		const { call } = household([], { photosDir: dir });
		const r = (await call('POST', '/api/recipes', { recipe: SOUP, images: [], cover: null })).body;
		const { secret } = (await call('POST', `/api/recipes/${r.id}/share`)).body.share;
		const { code } = (await call('POST', `/api/recipes/${r.id}/cook`)).body.room;
		const wrongCode = code === '000000' ? '000001' : '000000';
		for (let i = 0; i < 10; i++)
			expect((await call('POST', `/api/share/${secret}/join`, { code: wrongCode })).status).toBe(403);
		// Even the right one waits now.
		const blocked = await call('POST', `/api/share/${secret}/join`, { code });
		expect(blocked.status).toBe(429);
		expect(blocked.body.error).toMatch(/a little while/);
	});
});
