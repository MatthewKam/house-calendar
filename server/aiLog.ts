import type Anthropic from '@anthropic-ai/sdk';
import type { AccountsDB } from './accounts.ts';
import { USAGE_DAYS } from './usage.ts';
import type { AiKind } from '../shared/ai.ts';

// What asking Claude costs, per household per day (UTC) and kind: how many calls, how many gave an answer (a
// use), their tokens and their price. Never what was asked or answered, or by whom. In the accounts database,
// so it survives a restart; the monthly count a plan's limit will need is added up from it. Kept as long as
// the usage log (USAGE_DAYS), and a deleted household's go with it. The privacy page says so.
// Not seen: a call stopped before its answer came back (Anthropic may still charge for it).

type Usage = Anthropic.Beta.BetaUsage;

/** Dollars per million tokens, so also millionths of a dollar per token: in, written to the cache, read from it, out. */
interface Price {
	in: number;
	write: number;
	read: number;
	out: number;
}
/** Anthropic's prices (2026-11). Update when the model or its price changes (the calls ask for Opus 5.5; the rest are its fallbacks). */
const PRICES: Record<string, Price> = {
	'claude-opus-5-5': { in: 4, write: 5, read: 0.2, out: 20 },
	'claude-opus-5': { in: 5, write: 6.25, read: 0.5, out: 25 },
	'claude-opus-4-8': { in: 5, write: 6.25, read: 0.5, out: 25 },
};
/** A model not listed: priced high, so it's never made to look cheap. */
const UNKNOWN: Price = { in: 10, write: 12.5, read: 1, out: 50 };

interface Tokens {
	input_tokens: number;
	output_tokens: number;
	cache_creation_input_tokens: number | null;
	cache_read_input_tokens: number | null;
}

/** An answer's tokens and price (in millionths of a dollar), every try a fallback made included. */
export function costOf(model: string, usage: Usage) {
	const tries = (usage.iterations ?? []).filter((i) => i.type === 'message' || i.type === 'fallback_message');
	const parts: [string, Tokens][] = tries.length
		? tries.map((i) => [('model' in i && i.model) || model, i])
		: [[model, usage]];
	let input = 0;
	let output = 0;
	let micros = 0;
	for (const [m, t] of parts) {
		const p = PRICES[m] ?? UNKNOWN;
		const write = t.cache_creation_input_tokens ?? 0;
		const read = t.cache_read_input_tokens ?? 0;
		input += t.input_tokens + write + read;
		output += t.output_tokens;
		micros += t.input_tokens * p.in + write * p.write + read * p.read + t.output_tokens * p.out;
	}
	return { input, output, micros: Math.round(micros) };
}

/** Told of each answer Claude gave: what it took, and whether it could be used. */
export type Billed = (call: { kind: AiKind; model: string; usage: Usage; ok: boolean }) => void;

const day = (d: Date) => d.toISOString().slice(0, 10);

export function aiLog(accounts: AccountsDB, now = () => new Date(), onError: (err: unknown) => void = console.error) {
	const add = accounts.prepare(`
		INSERT INTO ai_daily (day, household_id, kind, calls, uses, input_tokens, output_tokens, cost_micros)
		VALUES (@day, @household, @kind, 1, @uses, @input, @output, @micros)
		ON CONFLICT (day, household_id, kind) DO UPDATE SET calls = calls + 1, uses = uses + excluded.uses,
			input_tokens = input_tokens + excluded.input_tokens, output_tokens = output_tokens + excluded.output_tokens,
			cost_micros = cost_micros + excluded.cost_micros`);
	return {
		/** One answer for this household. Never throws: the family still gets what they asked for. */
		record(household: string, call: Parameters<Billed>[0]) {
			try {
				const cost = costOf(call.model, call.usage);
				add.run({ day: day(now()), household, kind: call.kind, uses: call.ok ? 1 : 0, ...cost });
			} catch (err) {
				onError(err);
			}
		},
		/** Answers the household has had this calendar month (UTC). */
		usesThisMonth(household: string): number {
			return (
				accounts
					.prepare('SELECT COALESCE(SUM(uses), 0) AS n FROM ai_daily WHERE household_id = ? AND day >= ?')
					.get(household, `${day(now()).slice(0, 7)}-01`) as { n: number }
			).n;
		},
		/** Days older than about 13 months, deleted. Returns how many rows. */
		forgetOld(): number {
			const before = day(new Date(now().getTime() - USAGE_DAYS * 86_400_000));
			return accounts.prepare('DELETE FROM ai_daily WHERE day < ?').run(before).changes;
		},
	};
}
