import { describe, expect, it } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { aiProblem, Plain } from './aiProblem.ts';
import { household } from './testing.ts';

const RAW = '{"type":"error","request_id":"req_secret","error":{"message":"credit balance is too low"}}';
const api = (status: number) => Anthropic.APIError.generate(status, JSON.parse(RAW), RAW, new Headers());

describe('aiProblem', () => {
	it.each([
		[401, /key/],
		[429, /busy/],
		[529, /busy/],
		[413, /too big/],
		[400, /couldn't read that/],
		[500, /having trouble/],
	])('%i: says the kind of problem, never the API’s words', (status, words) => {
		expect(aiProblem(api(status), 'fallback')).toMatch(words);
		expect(aiProblem(api(status), 'fallback')).not.toMatch(/req_secret|credit/);
	});

	it('a slow or dropped connection, and anything unexpected', () => {
		expect(aiProblem(new Anthropic.APIConnectionTimeoutError(), 'fallback')).toMatch(/too long/);
		expect(aiProblem(new Anthropic.APIConnectionError({ message: 'ECONNRESET 10.0.0.1' }), 'fallback')).toBe(
			'fallback',
		);
		expect(aiProblem(new Error('connect ECONNREFUSED 10.0.0.1:443'), 'fallback')).toBe('fallback');
		expect(aiProblem(undefined, 'fallback')).toBe('fallback');
		expect(aiProblem(new Plain('That page is too big to read'), 'fallback')).toBe('That page is too big to read');
	});

	it('is what all four calls answer with', async () => {
		const fail = async () => {
			throw api(429);
		};
		const { call } = household([], { understand: fail, readRecipe: fail, dishIdeas: fail, surprise: fail });
		const ask = { time: null, kind: null, ask: null, seen: [] };
		for (const [url, body] of [
			['/api/capture', { text: 'Milk', timeZone: 'UTC' }],
			['/api/recipes/read', { text: 'Soup' }],
			['/api/recipes/ideas', ask],
			['/api/recipes/surprise', { ...ask, weather: null }],
		] as const) {
			expect(await call('POST', url, body), url).toEqual({
				status: 502,
				body: { error: 'Sprig is busy right now. Try again in a few minutes.' },
			});
		}
	});

	it("a website that can't be reached doesn't show the connection's own error", async () => {
		const { call } = household([], {
			readRecipe: async () => {
				throw new Error('not reached');
			},
			recipeFetch: (async () => {
				throw Object.assign(new TypeError('fetch failed'), {
					cause: new Error('connect ECONNREFUSED 93.184.216.34:443'),
				});
			}) as typeof fetch,
		});
		const res = await call('POST', '/api/recipes/read', { url: 'https://93.184.216.34/soup' });
		expect(res).toEqual({ status: 502, body: { error: 'Couldn’t reach that website' } });
	});
});
