import { afterEach, describe, expect, it, vi } from 'vitest';
import { reportCrash } from './crashes';

/** What reportCrash sent, by message. */
function sentMessages(fetch: ReturnType<typeof vi.fn>) {
	return fetch.mock.calls.map((c) => JSON.parse((c[1] as RequestInit).body as string).message as string);
}

describe('crash reports', () => {
	afterEach(() => vi.unstubAllGlobals());

	it("leave out the browser's own scripts, and say what a bare event was", () => {
		const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 })));
		vi.stubGlobal('fetch', fetch);
		reportCrash(new ReferenceError("Can't find variable: __firefox__"), 'uncaught');
		reportCrash(new TypeError("undefined is not an object (evaluating 'window.__firefox__.reader')"), 'uncaught');
		reportCrash(new Event('error'), 'uncaught promise');
		expect(sentMessages(fetch)).toEqual(['Event: error event']);
	});
});
