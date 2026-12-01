import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openAccounts } from './accounts.ts';
import { aiLog, costOf, type Billed } from './aiLog.ts';
import { claudeUnderstand } from './capture.ts';
import { claudeDishIdeas, claudeSurprise } from './dishIdeas.ts';
import { claudeReadRecipe } from './recipes.ts';
import { household } from './testing.ts';

type Usage = Anthropic.Beta.BetaUsage;
const usage = (u: object) =>
	({
		input_tokens: 0,
		output_tokens: 0,
		cache_creation_input_tokens: null,
		cache_read_input_tokens: null,
		iterations: null,
		...u,
	}) as Usage;
const OPUS = 'claude-opus-5-5';
const took = usage({ input_tokens: 5000, output_tokens: 1000 });

describe('what a call costs', () => {
	it('is its tokens at the price of the model that answered', () => {
		expect(costOf(OPUS, took)).toEqual({ input: 5000, output: 1000, micros: 40_000 });
		const cached = usage({ input_tokens: 100, cache_creation_input_tokens: 1000, cache_read_input_tokens: 1000 });
		expect(costOf(OPUS, cached)).toEqual({ input: 2100, output: 0, micros: 400 + 5000 + 200 });
	});

	it('includes every try a fallback made, each at its own price', () => {
		const t = (type: string, model: string) => ({ ...took, type, model });
		const u = usage({ ...took, iterations: [t('message', OPUS), t('fallback_message', 'claude-opus-4-8')] });
		expect(costOf('claude-opus-4-8', u)).toEqual({ input: 10_000, output: 2000, micros: 40_000 + 50_000 });
	});

	it('is never made to look cheap for a model not known', () => {
		expect(costOf('claude-new', took).micros).toBe(100_000);
	});
});

describe('the AI log', () => {
	function setup() {
		const accounts = openAccounts(':memory:');
		accounts.prepare(`INSERT INTO households (id, name, db_file, photos_dir) VALUES ('h1', 'x', '', '')`).run();
		let at = new Date('2026-11-30T23:00:00Z');
		const errors: unknown[] = [];
		const make = () =>
			aiLog(
				accounts,
				() => at,
				(e) => errors.push(e),
			);
		const rows = () => accounts.prepare('SELECT * FROM ai_daily ORDER BY day, kind').all();
		return { accounts, make, rows, errors, setAt: (d: string) => (at = new Date(d)) };
	}
	const call = (ok = true) => ({ kind: 'snap' as const, model: OPUS, usage: took, ok });

	it("adds up a day's calls, and counts only answers as uses", () => {
		const { make, rows } = setup();
		const log = make();
		log.record('h1', call());
		log.record('h1', call(false));
		expect(rows()).toEqual([
			{
				day: '2026-11-30',
				household_id: 'h1',
				kind: 'snap',
				calls: 2,
				uses: 1,
				input_tokens: 10_000,
				output_tokens: 2000,
				cost_micros: 80_000,
			},
		]);
	});

	it("keeps the month's count over a restart, and starts again each month", () => {
		const { make, setAt } = setup();
		make().record('h1', call());
		make().record('h1', { ...call(), kind: 'snap' });
		expect(make().usesThisMonth('h1')).toBe(2);
		setAt('2026-12-01T00:00:00Z');
		expect(make().usesThisMonth('h1')).toBe(0);
	});

	it('never throws, and forgets days over 13 months old and deleted households', () => {
		const { accounts, make, rows, errors, setAt } = setup();
		make().record('gone', call());
		expect(errors).toHaveLength(1);
		make().record('h1', call());
		setAt('2028-02-01T00:00:00Z');
		expect(make().forgetOld()).toBe(1);
		make().record('h1', call());
		accounts.prepare('DELETE FROM households').run();
		expect(rows()).toEqual([]);
	});
});

describe('each call to Claude', () => {
	let api: Server;
	let client: Anthropic;
	let answer = {};
	let sent: { headers: Record<string, unknown>; body: Record<string, unknown> };
	beforeAll(async () => {
		api = createServer((req, res) => {
			let body = '';
			req.on('data', (d: Buffer) => (body += d.toString()));
			req.on('end', () => {
				sent = { headers: req.headers, body: JSON.parse(body) as Record<string, unknown> };
				res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
			});
		});
		await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
		client = new Anthropic({ apiKey: 'test', baseURL: `http://127.0.0.1:${(api.address() as AddressInfo).port}` });
	});
	afterAll(() => {
		api.close();
	});
	const says = (text: string, stop_reason = 'end_turn') =>
		(answer = { type: 'message', model: OPUS, stop_reason, content: [{ type: 'text', text }], usage: took });

	const ctx = { today: '2026-01-01', now: 'Thursday 10:00', timeZone: 'UTC', speaker: null, family: [], lists: [] };
	const book = { time: null, kind: null, ask: null, seen: [], book: [], allergies: [], kids: [] };
	const KINDS: [string, (b: Billed) => Promise<unknown>][] = [
		['say', (b) => claudeUnderstand(client)({ text: 'Milk' }, ctx, undefined, b)],
		['snap', (b) => claudeUnderstand(client)({ image: { mediaType: 'image/jpeg', data: 'aaaa' } }, ctx, undefined, b)],
		['recipe', (b) => claudeReadRecipe(client)({ text: 'Soup' }, undefined, b)],
		['ideas', (b) => claudeDishIdeas(client)(book, undefined, b)],
		['surprise', (b) => claudeSurprise(client)({ ...book, from: 'new', weather: null }, undefined, b)],
	];

	it.each(KINDS)('%s: is billed even when its answer is cut off or refused, as no use', async (kind, ask) => {
		for (const stop of ['max_tokens', 'refusal']) {
			const calls: unknown[] = [];
			says('{"items": [', stop);
			await expect(ask((c) => calls.push(c))).rejects.toThrow();
			expect(calls).toMatchObject([{ kind, model: OPUS, ok: false, usage: { input_tokens: 5000 } }]);
		}
	});

	it('is a use when it gives an answer, asked for as before', async () => {
		says('{"items": []}');
		const calls: unknown[] = [];
		expect(await KINDS[0][1]((c) => calls.push(c))).toEqual([]);
		expect(calls).toMatchObject([{ kind: 'say', ok: true }]);
		expect(sent.headers['anthropic-beta']).toBe('server-side-fallback-2026-07-01,structured-outputs-2025-12-15');
		expect(sent.body).toMatchObject({ model: OPUS, fallbacks: 'default', output_config: { effort: 'low' } });
	});

	it.each([
		['/api/capture', { text: 'Milk', timeZone: 'UTC' }],
		['/api/recipes/read', { text: 'Soup' }],
		['/api/recipes/ideas', { time: null, kind: null, ask: null, seen: [] }],
		['/api/recipes/surprise', { time: null, kind: null, ask: null, seen: [], weather: null }],
	])("%s: tells the household's log", async (url, payload) => {
		says('nonsense');
		const calls: unknown[] = [];
		const { app } = household([], {
			understand: claudeUnderstand(client),
			readRecipe: claudeReadRecipe(client),
			dishIdeas: claudeDishIdeas(client),
			surprise: claudeSurprise(client),
			onAi: (c) => calls.push(c),
		});
		expect((await app.inject({ method: 'POST', url, payload })).statusCode).toBe(502);
		expect(calls).toHaveLength(1);
		await app.close();
	});
});
