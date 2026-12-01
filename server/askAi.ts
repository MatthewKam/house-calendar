import Anthropic from '@anthropic-ai/sdk';
import type { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { FastifyReply } from 'fastify';
import { Plain } from './aiProblem.ts';
import type { Billed } from './aiLog.ts';
import type { AiKind } from '../shared/ai.ts';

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

/**
 * Asks Claude and reads its answer. `billed` hears what it took before the answer is read, so a refused or cut-off
 * one, which costs too, is recorded (aiLog.ts).
 */
export async function askClaude<T>(
	client: Anthropic,
	ask: {
		kind: AiKind;
		maxTokens: number;
		format: Omit<ReturnType<typeof betaZodOutputFormat>, 'parse'> & { parse(content: string): T };
		system: string;
		content: Anthropic.Beta.BetaMessageParam['content'];
		/** What a refusal says to the family. */
		refused: string;
	},
	signal?: AbortSignal,
	billed?: Billed,
): Promise<T> {
	const response = await client.beta.messages.create(
		{
			model: 'claude-opus-5-5',
			max_tokens: ask.maxTokens,
			output_config: { effort: 'low', format: ask.format },
			// The second is what the library's own parse() sends.
			betas: ['server-side-fallback-2026-07-01', 'structured-outputs-2025-12-15'],
			fallbacks: 'default',
			system: ask.system,
			messages: [{ role: 'user', content: ask.content }],
		},
		askOptions(signal),
	);
	let ok = false;
	try {
		if (response.stop_reason === 'refusal') throw new Plain(ask.refused);
		const text = response.content.find((b) => b.type === 'text')?.text;
		if (!text) throw new Error(`Nothing came back (stop reason: ${response.stop_reason})`);
		const answer = ask.format.parse(text);
		ok = true;
		return answer;
	} finally {
		billed?.({ kind: ask.kind, model: response.model, usage: response.usage, ok });
	}
}
