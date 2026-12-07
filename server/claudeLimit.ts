import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AccountsDB } from './accounts.ts';
import { DAY_USED } from '../shared/limits.ts';
import { TWO_DAYS_MS, todayOf } from './localDay.ts';

// Asking Claude costs money: Snap it and Say it, reading a recipe, Dish ideas and Surprise me. Anyone
// can make a free account, so each household gets a fair amount and no more: plenty for a family, and a
// stop for anyone hammering it. Counted per household, in the
// accounts database when hosted, so a restart doesn't start the count again: when, not what or by whom, for
// two days. A day is the family's own, from midnight where they are (localDay.ts).

/** The calls that ask Claude, as "METHOD route". */
const ASKS_CLAUDE = new Set([
	'POST /api/capture',
	'POST /api/recipes/read',
	'POST /api/recipes/ideas',
	'POST /api/recipes/surprise',
]);

/** This request asks Claude. */
export const asksClaude = (req: FastifyRequest) => ASKS_CLAUDE.has(`${req.method} ${req.routeOptions.url}`);

export const CLAUDE_LIMITS = { perMinute: 6, perDay: 60 };

/** When a household has asked. */
export interface Asks {
	/** How many times since this long ago. */
	within(ms: number): number;
	/** How many times since then (an ISO time). */
	since(at: string): number;
	/** Once more, now. */
	add(): void;
}

/** Every household's, in the accounts database, for two days (so every zone's today is in it). */
export function askLog(accounts: AccountsDB, now = () => Date.now()) {
	const ago = (ms: number) => new Date(now() - ms).toISOString();
	const count = accounts.prepare('SELECT COUNT(*) AS n FROM ai_asks WHERE household_id = ? AND at > ?');
	const add = accounts.prepare('INSERT INTO ai_asks (household_id, at) VALUES (?, ?)');
	const forget = accounts.prepare('DELETE FROM ai_asks WHERE at <= ?');
	return {
		/** Those more than a day old, deleted. */
		forgetOld: () => forget.run(ago(TWO_DAYS_MS)).changes,
		household: (id: string): Asks => ({
			within: (ms) => (count.get(id, ago(ms)) as { n: number }).n,
			since: (at) => (count.get(id, at) as { n: number }).n,
			add: () => void add.run(id, ago(0)),
		}),
	};
}

/** A household's on its own, in memory (tests). */
function asksInMemory(): Asks {
	let asked: number[] = [];
	return {
		within: (ms) => asked.filter((at) => at > Date.now() - ms).length,
		since: (iso) => asked.filter((at) => at > Date.parse(iso)).length,
		add() {
			asked = [...asked.filter((at) => at > Date.now() - TWO_DAYS_MS), Date.now()];
		},
	};
}

export function registerClaudeLimit(app: FastifyInstance, limits = CLAUDE_LIMITS, asks = asksInMemory()) {
	app.addHook('preHandler', async (req, reply) => {
		if (!asksClaude(req)) return;
		if (asks.since(todayOf(req)) >= limits.perDay) {
			return reply.code(429).send({ error: DAY_USED });
		}
		if (asks.within(60_000) >= limits.perMinute) {
			return reply.code(429).send({ error: 'One moment: try again in a minute.' });
		}
		asks.add();
	});
}
