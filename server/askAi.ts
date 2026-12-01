import type { FastifyReply } from 'fastify';

// Asking Claude costs money, so an answer no one's waiting for is stopped: the sheet was closed, the phone left,
// or it's taken as long as the app waits (LONG_WAIT_MS in web/src/lib/api.ts, a little more).

const MOST_MS = 110_000;

/** Goes off when the one asking is gone, or it has taken too long. */
export function whileWaiting(reply: FastifyReply, most = MOST_MS): AbortSignal {
	const gone = new AbortController();
	const res = reply.raw;
	// 'close' comes after a finished answer too: only an unfinished one was left.
	const left = () => !res.writableEnded && gone.abort();
	if (res.destroyed) left();
	else res.once('close', left);
	return AbortSignal.any([gone.signal, AbortSignal.timeout(most)]);
}

/** How each call is made: stopped with `signal`, and tried again once at most (the library's own is twice). */
export const askOptions = (signal?: AbortSignal) => ({ signal, maxRetries: 1 });
