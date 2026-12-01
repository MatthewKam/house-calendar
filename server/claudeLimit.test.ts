import { describe, expect, it } from 'vitest';
import { openAccounts } from './accounts.ts';
import { askLog } from './claudeLimit.ts';
import { household } from './testing.ts';

const CALLS: [string, object][] = [
	['/api/capture', { text: 'Milk', timeZone: 'UTC' }],
	['/api/recipes/read', { text: 'Soup' }],
	['/api/recipes/ideas', { time: null, kind: null, ask: null, seen: [] }],
	['/api/recipes/surprise', { time: null, kind: null, ask: null, seen: [], weather: null }],
];

function setup(claudeLimits = { perMinute: 100, perDay: 3 }) {
	const accounts = openAccounts(':memory:');
	for (const id of ['a', 'b'])
		accounts.prepare("INSERT INTO households (id, name, db_file, photos_dir) VALUES (?, 'x', '', '')").run(id);
	let at = Date.parse('2026-12-01T12:00:00Z');
	const fail = () => Promise.reject(new Error('no'));
	/** The household's app, started (again): its AI always fails, which counts as asking. */
	const start = (id: string) => {
		const asks = askLog(accounts, () => at).household(id);
		const { call } = household([], {
			asks,
			claudeLimits,
			understand: fail,
			readRecipe: fail,
			dishIdeas: fail,
			surprise: fail,
		});
		return async (i = 0) => (await call('POST', ...CALLS[i])).status;
	};
	const later = (ms: number) => (at += ms);
	const rows = () => (accounts.prepare('SELECT COUNT(*) AS n FROM ai_asks').get() as { n: number }).n;
	return { accounts, start, later, rows, log: () => askLog(accounts, () => at) };
}

describe("a day's AI", () => {
	it('is counted over a restart, all four features together, each household its own', async () => {
		const { start } = setup();
		for (const i of [0, 1, 2]) expect(await start('a')(i)).toBe(502);
		for (const i of [0, 1, 2, 3]) expect(await start('a')(i)).toBe(429);
		expect(await start('b')(3)).toBe(502);
	});

	it("comes back 24 hours on, and a refused request isn't counted", async () => {
		const { start, later, rows } = setup();
		const ask = start('a');
		for (let i = 0; i < 5; i++) await ask();
		expect(rows()).toBe(3);
		later(86_399_000);
		expect(await ask()).toBe(429);
		later(1000);
		expect(await ask()).toBe(502);
	});

	it('is so many a minute too, over a restart', async () => {
		const { start, later } = setup({ perMinute: 2, perDay: 100 });
		await start('a')();
		await start('a')();
		expect(await start('a')()).toBe(429);
		later(60_000);
		expect(await start('a')()).toBe(502);
	});

	it('forgets times over a day old, and a deleted household', async () => {
		const { accounts, start, later, rows, log } = setup();
		await start('a')();
		later(86_400_000);
		await start('b')();
		expect(log().forgetOld()).toBe(1);
		expect(rows()).toBe(1);
		accounts.prepare("DELETE FROM households WHERE id = 'b'").run();
		expect(rows()).toBe(0);
	});
});
