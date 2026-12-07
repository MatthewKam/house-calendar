import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAccounts } from './accounts.ts';
import { plans, type HouseholdPlan } from './plans.ts';
import { canWear, PLANS } from '../shared/plans.ts';
import { household } from './testing.ts';

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'plans-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const off: HouseholdPlan = {
	now: () => null,
	ai: () => null,
	bytes: () => null,
	textures: () => null,
	apps: () => null,
};
const FREE = { plan: 'free', why: null, subscription: null } as const;
const CALLS: [string, object][] = [
	['/api/capture', { text: 'Milk', timeZone: 'UTC' }],
	['/api/recipes/read', { text: 'Soup' }],
	['/api/recipes/ideas', { time: null, kind: null, ask: null, seen: [] }],
	['/api/recipes/surprise', { time: null, kind: null, ask: null, seen: [], weather: null }],
];
/** A household whose AI all fails, on this plan; `asked` counts how often it was. */
function failing(plan: HouseholdPlan) {
	let asked = 0;
	const fail = async () => {
		asked++;
		throw new Error('no');
	};
	const h = household([], { plan, understand: fail, readRecipe: fail, dishIdeas: fail, surprise: fail });
	return { ...h, asked: () => asked };
}

describe('plans', () => {
	it('limit no one until they are turned on', () => {
		const accounts = openAccounts(':memory:');
		accounts.prepare(`INSERT INTO households (id, name, db_file, photos_dir) VALUES ('h', 'x', '', '')`).run();
		const make = (on: boolean) => plans(accounts, { on, usesThisMonth: () => 3 }).household('h');
		expect([make(false).ai(), make(false).bytes(), make(false).textures()]).toEqual([null, null, null]);
		expect(make(true).ai()).toEqual({ used: 3, limit: 5 });
		expect(make(true).bytes()).toBe(PLANS.free.bytes);
		expect(make(true).textures()).toEqual(['canvas']);
		expect([make(false).apps(), make(true).apps()]).toEqual([null, 5]);
		accounts.prepare(`UPDATE households SET premium_given_at = 'x'`).run();
		expect(make(true).ai()).toEqual({ used: 3, limit: 25 });
		expect(make(true).bytes()).toBe(PLANS.premium.bytes);
		expect(make(true).textures()).toBe(null);
		expect(make(true).apps()).toBe(15);
	});
});

describe("a plan's AI", () => {
	it.each(CALLS)('%s: is refused, without asking Claude, once the month is used', async (url, body) => {
		const { call, asked } = failing({ ...off, now: () => FREE, ai: () => ({ used: 5, limit: 5 }) });
		const res = await call('POST', url, body);
		expect(res.status).toBe(402);
		expect(res.body).toMatchObject({ premium: true });
		expect(res.body.error).toMatch(/this month's limit for Say it, flyers, recipes and dish ideas/);
		expect(asked()).toBe(0);
	});

	it('gives a use back when a call fails, and leaves everything else alone', async () => {
		const { call, asked } = failing({ ...off, ai: () => ({ used: 4, limit: 5 }) });
		for (let i = 0; i < 3; i++) expect((await call('POST', ...CALLS[1])).status).toBe(502);
		expect(asked()).toBe(3);
		const used = failing({ ...off, ai: () => ({ used: 5, limit: 5 }) });
		expect((await used.call('GET', '/api/recipes')).status).toBe(200);
	});

	it("can't be gone over by asking several at once", async () => {
		let answer = () => {};
		let asked = 0;
		const { app, call } = household([], {
			plan: { ...off, ai: () => ({ used: 4, limit: 5 }) },
			readRecipe: () => {
				asked++;
				return new Promise((_, no) => (answer = () => no(new Error('no'))));
			},
		});
		await app.ready();
		const first = call('POST', ...CALLS[1]);
		await expect.poll(() => asked).toBe(1);
		expect((await call('POST', ...CALLS[1])).status).toBe(429);
		answer();
		await first;
		expect(asked).toBe(1);
	});
});

describe("a plan's storage and textures", () => {
	const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(996)]);

	it('refuses new photos past its space, and keeps those already there', async () => {
		let bytes: number | null = null;
		const { app, call } = household([], { photosDir: dir, plan: { ...off, bytes: () => bytes } });
		const add = () =>
			app.inject({
				method: 'POST',
				url: '/api/photos?width=10&height=10',
				headers: { 'content-type': 'image/jpeg' },
				payload: JPEG,
			});
		expect((await add()).statusCode).toBe(201);
		bytes = 500;
		expect((await add()).statusCode).toBe(413);
		expect((await call('GET', '/api/photos')).body).toHaveLength(1);
		expect((await call('GET', '/api/uploads')).body).toEqual({ used: 1000, limit: 500 });
		bytes = 5000;
		expect((await add()).statusCode).toBe(201);
	});

	it('lets only its textures be picked, but one already worn stays', async () => {
		let textures: readonly string[] | null = null;
		const { call } = household([], { plan: { ...off, textures: () => textures } });
		const pick = async (value: string) => (await call('PUT', '/api/settings/texture', { value })).status;
		expect(await pick('stone')).toBe(200);
		textures = PLANS.free.textures;
		expect(await pick('stone')).toBe(200);
		expect(await pick('paper')).toBe(402);
		expect((await call('GET', '/api/settings')).body.texture).toBe('stone');
		expect(await pick('canvas')).toBe(200);
		expect(await pick('')).toBe(200);
		expect(await pick('stone')).toBe(402);
		expect((await call('PUT', '/api/settings/accent', { value: 'stone' })).status).toBe(200);
	});
});

describe('what a family is told of its plan', () => {
	const plan: HouseholdPlan = {
		...off,
		now: () => FREE,
		ai: () => ({ used: 2, limit: 5 }),
		textures: () => ['canvas'],
	};

	it("is what's used, for a grown-up, and nothing while plans are off", async () => {
		expect((await household([], { plan }).call('GET', '/api/plan')).body).toMatchObject({
			plan: { plan: 'free', why: null, ai: { used: 2, limit: 5 }, textures: ['canvas'] },
		});
		expect((await household([], { plan: off }).call('GET', '/api/plan')).body).toEqual({ plan: null });
		expect((await household().call('GET', '/api/plan')).body).toEqual({ plan: null });
	});

	it.each([
		[true, 200],
		[false, 403],
	])('is for an unlocked device only (unlocked: %s)', async (parent, status) => {
		const { app } = household([], { plan });
		app.addHook('onRequest', async (req) => {
			req.raw.viewer = {
				role: 'kid',
				memberId: null,
				parent,
				holder: false,
				actor: null,
				guardians: [],
				stillParent: () => {},
			};
		});
		expect((await app.inject('/api/plan')).statusCode).toBe(status);
	});

	it.each([
		[FREE, true],
		[{ plan: 'premium', why: 'given', subscription: null } as const, false],
	])('offers Premium at a limit only on Free (%o)', async (now, premium) => {
		const ai = () => ({ used: 25, limit: 25 });
		const asked = await failing({ ...off, now: () => now, ai }).call('POST', ...CALLS[1]);
		expect([asked.status, asked.body.premium]).toEqual([402, premium]);
		const { app } = household([], { photosDir: dir, plan: { ...off, now: () => now, bytes: () => 10 } });
		const photo = await app.inject({
			method: 'POST',
			url: '/api/photos?width=10&height=10',
			headers: { 'content-type': 'image/jpeg' },
			payload: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(996)]),
		});
		expect([photo.statusCode, photo.json().premium]).toEqual([413, premium]);
	});
});

describe('a texture', () => {
	it('can be picked when the plan has it, or kept when worn already', () => {
		expect(canWear('paper', null, '')).toBe(true);
		expect(canWear('paper', undefined, '')).toBe(true);
		expect(canWear('canvas', ['canvas'], '')).toBe(true);
		expect(canWear('', ['canvas'], 'paper')).toBe(true);
		expect(canWear('paper', ['canvas'], 'paper')).toBe(true);
		expect(canWear('paper', ['canvas'], 'stone')).toBe(false);
	});
});
