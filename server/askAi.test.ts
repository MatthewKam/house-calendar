import { describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify from 'fastify';
import { aiProblem } from './aiProblem.ts';
import { askOptions, whileWaiting } from './askAi.ts';
import { claudeUnderstand } from './capture.ts';
import { claudeDishIdeas, claudeSurprise } from './dishIdeas.ts';
import { claudeReadRecipe } from './recipes.ts';
import { household } from './testing.ts';

const ask = { time: null, kind: null, ask: null, seen: [] };
const CALLS: [string, object][] = [
	['/api/capture', { text: 'Milk', timeZone: 'UTC' }],
	['/api/recipes/read', { text: 'Soup' }],
	['/api/recipes/ideas', ask],
	['/api/recipes/surprise', { ...ask, weather: null }],
];

/** A household whose AI never answers until it's stopped. */
function slow() {
	const signals: (AbortSignal | undefined)[] = [];
	let began = () => {};
	const hang = (signal?: AbortSignal) =>
		new Promise<never>((_, no) => {
			signals.push(signal);
			signal?.addEventListener('abort', () => no(new Anthropic.APIUserAbortError()));
			began();
		});
	const h = household([], {
		understand: (_i, _c, signal) => hang(signal),
		readRecipe: (_i, signal) => hang(signal),
		dishIdeas: (_i, signal) => hang(signal),
		surprise: (_i, signal) => hang(signal),
	});
	return { ...h, signals, started: () => new Promise<void>((yes) => (began = yes)) };
}

describe('an answer no one waits for', () => {
	it.each(CALLS)('%s: is stopped when the one asking leaves', async (url, body) => {
		const { app, signals, started } = slow();
		await app.listen({ port: 0, host: '127.0.0.1' });
		const port = (app.server.address() as AddressInfo).port;
		const leave = new AbortController();
		const going = started();
		const asking = fetch(`http://127.0.0.1:${port}${url}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
			signal: leave.signal,
		}).catch((e: Error) => e.name);
		await going;
		expect(signals[0]?.aborted).toBe(false);
		leave.abort();
		expect(await asking).toBe('AbortError');
		await expect.poll(() => signals[0]?.aborted).toBe(true);
		await app.close();
	});

	it('is stopped when it takes too long, and not once it was answered', async () => {
		const app = Fastify();
		let signal: AbortSignal | undefined;
		app.get('/slow', async (_req, reply) => {
			signal = whileWaiting(reply, 30);
			await new Promise((r) => setTimeout(r, 80));
			return { stopped: signal.aborted };
		});
		app.get('/quick', async (_req, reply) => {
			signal = whileWaiting(reply, 60_000);
			return {};
		});
		expect((await app.inject('/slow')).json()).toEqual({ stopped: true });
		await app.inject('/quick');
		await new Promise((r) => setTimeout(r, 30));
		expect(signal!.aborted).toBe(false);
		expect(aiProblem(new Anthropic.APIUserAbortError(), 'fallback')).toMatch(/too long/);
	});

	it('tries again once at most, and not at all once stopped (every call)', async () => {
		let tries = 0;
		const api = createServer((_req, res) => {
			tries++;
			res.writeHead(500, { 'content-type': 'application/json', 'retry-after-ms': '1' }).end('{}');
		});
		await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
		const client = new Anthropic({
			apiKey: 'test',
			baseURL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
		});
		const book = { ...ask, book: [], allergies: [], kids: [] };
		const ctx = { today: '2026-01-01', now: 'Thursday 10:00', timeZone: 'UTC', speaker: null, family: [], lists: [] };
		const calls = [
			(s?: AbortSignal) => claudeUnderstand(client)({ text: 'Milk' }, ctx, s),
			(s?: AbortSignal) => claudeReadRecipe(client)({ text: 'Soup' }, s),
			(s?: AbortSignal) => claudeDishIdeas(client)(book, s),
			(s?: AbortSignal) => claudeSurprise(client)({ ...book, from: 'new', weather: null }, s),
		];
		for (const call of calls) {
			tries = 0;
			await expect(call()).rejects.toThrow();
			expect(tries).toBe(2);
			await expect(call(AbortSignal.abort())).rejects.toThrow();
			expect(tries).toBe(2);
		}
		expect(askOptions().maxRetries).toBe(1);
		api.close();
	});
});
