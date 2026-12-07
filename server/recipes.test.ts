import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { household } from './testing.ts';
import { privateAddress } from './publicFetch.ts';
import type { RecipeInput } from './recipes.ts';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RecipeFields } from '../shared/recipes.ts';

const BULGOGI: RecipeFields = {
	title: 'Bulgogi',
	servings: 4,
	totalMinutes: 40,
	activeMinutes: 20,
	ingredients: [
		{ group: 'For the marinade', amount: 0.25, unit: 'cup', item: 'soy sauce' },
		{ group: null, amount: 1.5, unit: 'lb', item: 'ribeye, thinly sliced' },
	],
	steps: ['Mix the marinade.', 'Marinate the beef.', 'Sear in a hot pan.'],
	notes: null,
	prepAhead: [{ what: 'Marinate the beef', hoursBefore: 4 }],
	proteins: ['beef'],
	vegetables: ['onion'],
	types: ['korean'],
	meal: 'dinner',
	sourceUrl: null,
};
// A tiny JPEG's worth of bytes (the server keeps what the app sends; it's shrunk there).
const PICTURE = { mediaType: 'image/jpeg' as const, data: Buffer.from('a jpeg').toString('base64') };

let dir: string;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A recipe page with recipe data too thin for code (no steps): Claude reads it. */
const THIN_PAGE = `<html><head><meta property="og:image" content="/dish.jpg">
		<script type="application/ld+json">{"@graph":[{"@type":"WebPage"},{"@type":"Recipe","name":"Bulgogi","recipeIngredient":["1/4 cup soy sauce"]}]}</script>
		</head><body><p>My life story…</p></body></html>`;

/** A recipe page with whole recipe data, as most recipe sites have: code reads it. */
const FULL_PAGE = `<html><head>
		<script type="application/ld+json">{"@context":"https://schema.org","@type":"Recipe","name":"Beef Bulgogi",
		"image":["https://food.example/dish.jpg"],"recipeYield":["4","4 servings"],"prepTime":"PT15M","totalTime":"PT25M",
		"recipeIngredient":["1/3 cup soy sauce","1 &frac12; lb ribeye, thinly sliced"],
		"recipeInstructions":[{"@type":"HowToStep","text":"Marinate the beef overnight."},{"@type":"HowToStep","text":"Cook in a hot pan."}],
		"recipeCuisine":"Korean"}</script></head><body><p>My life story…</p></body></html>`;

function setup(page = THIN_PAGE, readRecipe = true) {
	dir = mkdtempSync(join(tmpdir(), 'recipes-'));
	const seen: RecipeInput[] = [];
	const fetched: string[] = [];
	const h = household([], {
		photosDir: dir,
		readRecipe: readRecipe
			? async (input) => {
					seen.push(input);
					return {
						recipe: BULGOGI,
						cover: 'images' in input ? { image: 0, x: 0.1, y: 0.2, width: 0.5, height: 0.4 } : null,
					};
				}
			: undefined,
		recipeFetch: (async (url: URL | string) => {
			fetched.push(String(url));
			return String(url).endsWith('/dish.jpg')
				? new Response(Buffer.from('dish'), { headers: { 'content-type': 'image/jpeg' } })
				: new Response(page, { headers: { 'content-type': 'text/html' } });
		}) as unknown as typeof fetch,
		// A public site, and one at home.
		recipeResolve: async (host) => [{ address: host === 'router.home' ? '192.168.1.1' : '93.184.216.34' }],
	});
	return { ...h, seen, fetched };
}

describe('recipes', () => {
	it('reads pictures into a draft, then keeps the checked recipe with its pictures', async () => {
		const { call, seen } = setup();
		const draft = await call('POST', '/api/recipes/read', { images: [PICTURE, PICTURE] });
		expect(draft.body).toEqual({
			recipe: BULGOGI,
			cover: { image: 0, x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
			image: null,
		});
		expect(seen[0]).toEqual({ images: [PICTURE, PICTURE] });
		// Reading keeps nothing.
		expect((await call('GET', '/api/recipes')).body).toEqual([]);

		// Saved with both pictures and a cut-out cover (the third).
		const saved = await call('POST', '/api/recipes', {
			recipe: BULGOGI,
			images: [PICTURE, PICTURE, PICTURE],
			cover: 2,
		});
		expect(saved.status).toBe(201);
		expect(saved.body).toMatchObject({ title: 'Bulgogi', coverId: saved.body.images[2].id });
		expect(saved.body.images).toHaveLength(3);
		const picture = saved.body.images[0];
		expect(existsSync(join(dir, 'recipes', `${picture.id}.jpg`))).toBe(true);
		expect((await call('GET', '/api/recipes')).body.map((r: { title: string }) => r.title)).toEqual(['Bulgogi']);

		// Changed: its words, not its pictures.
		const changed = await call('PUT', `/api/recipes/${saved.body.id}`, {
			...BULGOGI,
			title: 'Beef bulgogi',
			servings: 6,
		});
		expect(changed.body).toMatchObject({ title: 'Beef bulgogi', servings: 6, coverId: saved.body.coverId });
		expect(changed.body.images).toHaveLength(3);

		// Deleted, with its pictures.
		expect((await call('DELETE', `/api/recipes/${saved.body.id}`)).status).toBe(204);
		expect(existsSync(join(dir, 'recipes', `${picture.id}.jpg`))).toBe(false);
		expect((await call('GET', '/api/recipes')).body).toEqual([]);
	});

	it('reads a link with whole recipe data by code: nothing asked, its photo kept, and free without a key', async () => {
		const { call, seen, fetched } = setup(FULL_PAGE);
		const draft = await call('POST', '/api/recipes/read', { url: 'https://food.example/bulgogi' });
		expect(draft.status).toBe(200);
		expect(seen).toEqual([]);
		expect(draft.body.recipe).toMatchObject({
			title: 'Beef Bulgogi',
			servings: 4,
			totalMinutes: 25,
			activeMinutes: 15,
			ingredients: [
				{ group: null, amount: 1 / 3, unit: 'cup', item: 'soy sauce' },
				{ group: null, amount: 1.5, unit: 'lb', item: 'ribeye, thinly sliced' },
			],
			steps: ['Marinate the beef overnight.', 'Cook in a hot pan.'],
			prepAhead: [{ what: 'Marinate the beef overnight.', hoursBefore: 12 }],
			proteins: ['beef'],
			types: ['Korean'],
			sourceUrl: 'https://food.example/bulgogi',
		});
		expect(fetched).toContain('https://food.example/dish.jpg');
		expect(draft.body.image).toEqual({ mediaType: 'image/jpeg', data: Buffer.from('dish').toString('base64') });

		// The app's own way in (POST /api/recipes/link): the same, and without Claude at all.
		const keyless = setup(FULL_PAGE, false);
		const link = await keyless.call('POST', '/api/recipes/link', { url: 'https://food.example/bulgogi' });
		expect(link.body.draft.recipe.title).toBe('Beef Bulgogi');
		expect(link.body.draft.image).not.toBeNull();
	});

	it('says when a link has no recipe data to read for free, and never opens a home address', async () => {
		const { call, seen } = setup(THIN_PAGE);
		expect((await call('POST', '/api/recipes/link', { url: 'https://food.example/bulgogi' })).body).toEqual({
			draft: null,
		});
		expect(seen).toEqual([]);
		const home = await call('POST', '/api/recipes/link', { url: 'http://router.home/admin' });
		expect(home.status).toBe(502);
		expect((await call('POST', '/api/recipes/link', { url: 'not a link' })).status).toBe(400);
		// It opens other sites: 20 a minute.
		for (let i = 0; i < 18; i++) await call('POST', '/api/recipes/link', { url: 'https://food.example/bulgogi' });
		expect((await call('POST', '/api/recipes/link', { url: 'https://food.example/bulgogi' })).status).toBe(429);
	});

	it("reads a link from the page's recipe data, keeping its photo, and never a home address", async () => {
		const { call, seen, fetched } = setup();
		const draft = await call('POST', '/api/recipes/read', { url: 'https://food.example/bulgogi' });
		expect(draft.status).toBe(200);
		expect(draft.body.recipe.sourceUrl).toBe('https://food.example/bulgogi');
		// Claude got the recipe data, not the life story.
		const text = (seen[0] as { page: { text: string } }).page.text;
		expect(text).toContain('"recipeIngredient"');
		expect(text).not.toContain('life story');
		// The page's photo came along.
		expect(fetched).toContain('https://food.example/dish.jpg');
		expect(draft.body.image).toEqual({ mediaType: 'image/jpeg', data: Buffer.from('dish').toString('base64') });

		const home = await call('POST', '/api/recipes/read', { url: 'http://router.home/admin' });
		expect(home.status).toBe(502);
		expect(home.body.error).toMatch(/public web page/);
		expect((await call('POST', '/api/recipes/read', { url: 'not a link' })).status).toBe(400);
	});

	it('adds photos of the dish and of a step, picks the main one, and takes one out', async () => {
		const { call } = setup();
		const saved = (await call('POST', '/api/recipes', { recipe: BULGOGI, images: [PICTURE], cover: null })).body;
		// A photo of step 2 (how the beef should look by then), and two more of the dish.
		const withStep = await call('POST', `/api/recipes/${saved.id}/images`, { images: [PICTURE], step: 2 });
		expect(withStep.body.images.map((i: { step: number | null }) => i.step)).toEqual([null, 2]);
		const more = (await call('POST', `/api/recipes/${saved.id}/images`, { images: [PICTURE, PICTURE], step: null }))
			.body;
		expect(more.images.map((i: { step: number | null }) => i.step)).toEqual([null, 2, null, null]);

		// The main photo: one of the dish's, never a step's.
		const dish = more.images[3].id;
		expect((await call('PUT', `/api/recipes/${saved.id}/cover`, { imageId: more.images[1].id })).status).toBe(404);
		expect((await call('PUT', `/api/recipes/${saved.id}/cover`, { imageId: dish })).body.coverId).toBe(dish);

		// No main photo (a default picture), then one again.
		expect((await call('PUT', `/api/recipes/${saved.id}/cover`, { imageId: null })).body).toMatchObject({
			coverId: null,
			noCover: true,
		});
		expect((await call('PUT', `/api/recipes/${saved.id}/cover`, { imageId: dish })).body).toMatchObject({
			coverId: dish,
			noCover: false,
		});

		// Taken out: the main one goes back to none picked.
		const gone = (await call('DELETE', `/api/recipes/${saved.id}/images/${dish}`)).body;
		expect([gone.coverId, gone.images.length]).toEqual([null, 3]);
		expect(existsSync(join(dir, 'recipes', `${dish}.jpg`))).toBe(false);
	});

	it('keeps what was left empty as empty (not 0 or "")', async () => {
		const { call } = setup();
		const salt = { group: null, amount: null, unit: null, item: 'salt' };
		const saved = await call('POST', '/api/recipes', {
			recipe: { ...BULGOGI, servings: null, totalMinutes: null, notes: null, ingredients: [salt] },
			images: [],
			cover: null,
		});
		expect(saved.body).toMatchObject({ servings: null, totalMinutes: null, notes: null, ingredients: [salt] });
	});

	it("keeps the times it's been cooked, and everyone's rating with the family's average", async () => {
		dir = mkdtempSync(join(tmpdir(), 'recipes-'));
		const { app, call } = household(
			[
				{ id: 'mom', name: 'Mom' },
				{ id: 'dad', name: 'Dad' },
				{ id: 'kid', name: 'Kid' },
			],
			{ photosDir: dir },
		);
		// Who's asking, as the front server would say (none: the household app on its own).
		let viewer: object | undefined;
		app.addHook('onRequest', async (req) => {
			req.raw.viewer = viewer as never;
		});
		const id = (await call('POST', '/api/recipes', { recipe: BULGOGI, images: [], cover: null })).body.id;
		expect((await call('GET', '/api/recipes')).body[0]).toMatchObject({
			cooked: { times: 0, averageMinutes: null, lastAt: null },
			ratings: [],
			rating: null,
		});

		// Cooked twice: 40 and 50 minutes.
		await call('POST', `/api/recipes/${id}/cooks`, { minutes: 40 });
		const twice = (await call('POST', `/api/recipes/${id}/cooks`, { minutes: 50 })).body;
		expect(twice.cooked).toMatchObject({ times: 2, averageMinutes: 45 });

		// Mom 5, Kid 4, Dad 3: 4 on average.
		for (const [who, stars] of [
			['mom', 5],
			['kid', 4],
			['dad', 3],
		] as const)
			await call('PUT', `/api/recipes/${id}/ratings/${who}`, { stars });
		const rated = (await call('GET', '/api/recipes')).body[0];
		expect([rated.rating, rated.ratings.length]).toEqual([4, 3]);

		// Signed in: Dad (a parent, not the holder) changes his own and the kid's, not Mom's.
		const dad = {
			role: 'guardian',
			memberId: 'dad',
			parent: true,
			holder: false,
			guardians: ['mom', 'dad'],
			actor: 'dad',
			stillParent() {},
		};
		viewer = dad;
		expect((await call('PUT', `/api/recipes/${id}/ratings/dad`, { stars: 4 })).status).toBe(200);
		expect((await call('PUT', `/api/recipes/${id}/ratings/kid`, { stars: 5 })).status).toBe(200);
		expect((await call('PUT', `/api/recipes/${id}/ratings/mom`, { stars: 1 })).status).toBe(403);
		// Rating is done on a grown-up's screen: not on the kid's own device. The holder: anyone's (and taking one back).
		viewer = { ...dad, role: 'kid', memberId: 'kid', parent: false, actor: 'kid' };
		expect((await call('PUT', `/api/recipes/${id}/ratings/kid`, { stars: 3 })).status).toBe(403);
		expect((await call('PUT', `/api/recipes/${id}/ratings/dad`, { stars: 1 })).status).toBe(403);
		viewer = { ...dad, memberId: 'mom', holder: true, actor: 'mom' };
		const last = (await call('PUT', `/api/recipes/${id}/ratings/dad`, { stars: null })).body;
		expect(last.ratings.map((r: { memberId: string }) => r.memberId).sort()).toEqual(['kid', 'mom']);
		// Mom 5 and the kid's 5 (set by Dad).
		expect(last.rating).toBe(5);
	});

	it("keeps the family's tags and notes after cooking (who wrote each), a parent's to change", async () => {
		dir = mkdtempSync(join(tmpdir(), 'recipes-'));
		const { app, call } = household(
			[
				{ id: 'mom', name: 'Mom' },
				{ id: 'kid', name: 'Kid' },
			],
			{ photosDir: dir },
		);
		let viewer: object | undefined;
		app.addHook('onRequest', async (req) => {
			req.raw.viewer = viewer as never;
		});
		const id = (await call('POST', '/api/recipes', { recipe: BULGOGI, images: [], cover: null })).body.id;
		expect((await call('GET', '/api/recipes')).body[0]).toMatchObject({ tags: [], cookNotes: [] });

		// Tags: trimmed, each once.
		const tagged = await call('PUT', `/api/recipes/${id}/tags`, {
			tags: [' Kid approved ', 'kid approved', 'Freezes   well', 'Taco Tuesday'],
		});
		expect(tagged.body.tags).toEqual(['Kid approved', 'Freezes well', 'Taco Tuesday']);

		// Mom, signed in, saves a time with a note, then writes another; newest first, with who.
		const mom = {
			role: 'guardian',
			memberId: 'mom',
			parent: true,
			holder: true,
			guardians: ['mom'],
			actor: 'mom',
			stillParent() {},
		};
		viewer = mom;
		const cooked = (await call('POST', `/api/recipes/${id}/cooks`, { minutes: 35, note: '  Half the sugar  ' })).body;
		expect(cooked.cooked.times).toBe(1);
		expect(cooked.cookNotes).toMatchObject([{ text: 'Half the sugar', memberId: 'mom' }]);
		const two = (await call('POST', `/api/recipes/${id}/notes`, { text: 'Kids loved it' })).body.cookNotes;
		expect(two.map((n: { text: string }) => n.text)).toEqual(['Kids loved it', 'Half the sugar']);
		// No note (or a blank one) is just the time.
		expect((await call('POST', `/api/recipes/${id}/cooks`, { minutes: 30, note: ' ' })).body.cookNotes).toHaveLength(2);

		// Changed and taken out.
		const changed = (await call('PUT', `/api/recipes/${id}/notes/${two[0].id}`, { text: 'Kids loved it!' })).body;
		expect(changed.cookNotes[0]).toMatchObject({ text: 'Kids loved it!', memberId: 'mom' });
		const left = (await call('DELETE', `/api/recipes/${id}/notes/${two[1].id}`)).body.cookNotes;
		expect(left.map((n: { text: string }) => n.text)).toEqual(['Kids loved it!']);
		expect((await call('DELETE', `/api/recipes/${id}/notes/${two[1].id}`)).status).toBe(404);
		expect((await call('POST', `/api/recipes/${id}/notes`, { text: '   ' })).status).toBe(400);

		// A kid's device: a time without a note is fine; tags and notes aren't theirs.
		viewer = { ...mom, role: 'kid', memberId: 'kid', parent: false, holder: false, actor: 'kid' };
		expect((await call('POST', `/api/recipes/${id}/cooks`, { minutes: 20 })).status).toBe(200);
		expect((await call('POST', `/api/recipes/${id}/cooks`, { minutes: 20, note: 'yum' })).status).toBe(403);
		expect((await call('PUT', `/api/recipes/${id}/tags`, { tags: [] })).status).toBe(403);
		expect((await call('POST', `/api/recipes/${id}/notes`, { text: 'yum' })).status).toBe(403);
		expect((await call('DELETE', `/api/recipes/${id}/notes/${two[0].id}`)).status).toBe(403);
	});

	it('says so when reading is off, and checks what it keeps', async () => {
		dir = mkdtempSync(join(tmpdir(), 'recipes-'));
		const { call } = household([], { photosDir: dir });
		expect((await call('GET', '/api/recipes/reading')).body).toEqual({ on: false, pictures: true });
		expect((await call('POST', '/api/recipes/read', { images: [PICTURE] })).status).toBe(503);
		expect(
			(await call('POST', '/api/recipes', { recipe: { ...BULGOGI, title: '' }, images: [], cover: null })).status,
		).toBe(400);
		expect((await call('PUT', '/api/recipes/nope', BULGOGI)).status).toBe(404);
	});
});

describe('reading a link safely', () => {
	const reader = async () => ({ recipe: BULGOGI, cover: null });
	const publicDns = async () => [{ address: '93.184.216.34' }];

	it('knows private addresses, IPv6 ones and IPv4 wrapped in IPv6', () => {
		for (const ip of ['10.0.0.1', '127.0.0.1', '100.64.0.1', '169.254.169.254', '172.20.0.1', '192.168.1.1', '0.0.0.0'])
			expect(privateAddress(ip), ip).toBe(true);
		for (const ip of ['::1', '::', 'fdaa:0:1::2', 'fe80::1', '::ffff:10.0.0.1', '::ffff:127.0.0.1', 'ff02::1'])
			expect(privateAddress(ip), ip).toBe(true);
		for (const ip of ['93.184.216.34', '8.8.8.8', '2606:4700::1111', '::ffff:93.184.216.34'])
			expect(privateAddress(ip), ip).toBe(false);
	});

	it('checks every redirect, and gives up on one that leads home', async () => {
		dir = mkdtempSync(join(tmpdir(), 'recipes-'));
		const { call } = household([], {
			photosDir: dir,
			readRecipe: reader,
			recipeFetch: (async () =>
				new Response(null, {
					status: 302,
					headers: { location: 'http://169.254.169.254/latest' },
				})) as unknown as typeof fetch,
			recipeResolve: publicDns,
		});
		const res = await call('POST', '/api/recipes/read', { url: 'https://food.example/bulgogi' });
		expect(res.status).toBe(502);
		expect(res.body.error).toMatch(/public web page/);
	});

	it('stops reading a page that is too big', async () => {
		dir = mkdtempSync(join(tmpdir(), 'recipes-'));
		const huge = new ReadableStream({
			pull: (c) => c.enqueue(new Uint8Array(1_000_000)),
		});
		const { call } = household([], {
			photosDir: dir,
			readRecipe: reader,
			recipeFetch: (async () =>
				new Response(huge, { headers: { 'content-type': 'text/html' } })) as unknown as typeof fetch,
			recipeResolve: publicDns,
		});
		const res = await call('POST', '/api/recipes/read', { url: 'https://food.example/bulgogi' });
		expect(res.status).toBe(502);
		expect(res.body.error).toMatch(/too big/);
	});

	it('checks the address again as it connects, so a site that changes its address is still refused', async () => {
		dir = mkdtempSync(join(tmpdir(), 'recipes-'));
		const server = createServer((_req, res) => res.end('<html>inside</html>'));
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const { port } = server.address() as AddressInfo;
		// The check is told it's public; the real connection finds it's this machine.
		const { call } = household([], { photosDir: dir, readRecipe: reader, recipeResolve: publicDns });
		const res = await call('POST', '/api/recipes/read', { url: `http://localhost:${port}/` });
		server.close();
		expect(res.status).toBe(502);
		expect(res.body.error).toMatch(/public web page/);
	});
});

describe("a recipe's link", () => {
	it('is a web address, never a script', async () => {
		dir = mkdtempSync(join(tmpdir(), 'recipes-'));
		const { call } = household([], { photosDir: dir });
		const sneaky = { ...BULGOGI, sourceUrl: 'javascript:alert(1)' };
		expect((await call('POST', '/api/recipes', { recipe: sneaky, images: [], cover: null })).status).toBe(400);
		const fine = { ...BULGOGI, sourceUrl: 'https://food.example/bulgogi' };
		expect((await call('POST', '/api/recipes', { recipe: fine, images: [], cover: null })).status).toBe(201);
	});
});

describe('pasted text', () => {
	it('is read into a draft, with nothing fetched or kept', async () => {
		const { call, seen, fetched } = setup();
		const res = await call('POST', '/api/recipes/read', { text: ' Bulgogi\n1/4 cup soy sauce\nhttps://food.example ' });
		expect(res.body).toEqual({ recipe: BULGOGI, cover: null, image: null });
		expect(seen).toEqual([{ text: 'Bulgogi\n1/4 cup soy sauce\nhttps://food.example' }]);
		expect(fetched).toEqual([]);
		expect((await call('GET', '/api/recipes')).body).toEqual([]);
	});

	it('is not read when empty or too long', async () => {
		const { call, seen } = setup();
		expect((await call('POST', '/api/recipes/read', { text: '  ' })).status).toBe(400);
		expect((await call('POST', '/api/recipes/read', { text: 'x'.repeat(60_001) })).status).toBe(400);
		expect(seen).toEqual([]);
	});
});

describe('asking Claude', () => {
	it('stops a household that asks too often, with a friendly word', async () => {
		dir = mkdtempSync(join(tmpdir(), 'recipes-'));
		const { call } = household([], {
			photosDir: dir,
			readRecipe: async () => ({ recipe: BULGOGI, cover: null }),
			claudeLimits: { perMinute: 2, perDay: 3 },
		});
		const read = () => call('POST', '/api/recipes/read', { images: [PICTURE] });
		expect((await read()).status).toBe(200);
		expect((await read()).status).toBe(200);
		const third = await read();
		expect(third.status).toBe(429);
		expect(third.body.error).toMatch(/minute/);
	});
});
