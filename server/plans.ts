import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { AccountsDB } from './accounts.ts';
import { PLANS, type Plan, type PlanAnswer, type PremiumWhy, type Subscription } from '../shared/plans.ts';

// Which plan each household is on, Free or Premium, and what that allows (shared/plans.ts): AI, storage and
// textures. A household has Premium when a guardian in it is the admin (ADMIN_EMAIL), the admin gave it one
// (the admin page), or one of them bought it (purchases.ts). Asked each time, so a change counts straight away.
// Until PLANS_ON=1 no one is limited by plan: storage and AI have the limits everyone had before.

/** What a household's app asks about its own plan; each null while plans are off. */
export interface HouseholdPlan {
	/** The plan it's on, and why it has Premium. */
	now(): { plan: Plan; why: PremiumWhy | null; subscription: Subscription | null } | null;
	/** AI answers so far this month, and how many its plan has. */
	ai(): { used: number; limit: number } | null;
	/** Bytes its photos, videos and recipe pictures may take. */
	bytes(): number | null;
	/** The textures it can pick (null: all). */
	textures(): readonly string[] | null;
	/** Apps it can have synced into its calendar. */
	apps(): number | null;
}

export function plans(
	accounts: AccountsDB,
	opts: {
		on?: boolean;
		adminEmail?: string;
		usesThisMonth: (household: string) => number;
		subscription?: (household: string) => Subscription | null;
	},
) {
	const admin = opts.adminEmail?.trim().toLowerCase();
	const isAdmins = accounts.prepare(`
		SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id
		WHERE m.household_id = @id AND m.role = 'guardian'
			AND (lower(u.email) = @admin
				OR EXISTS (SELECT 1 FROM identities i WHERE i.user_id = u.id AND lower(i.email) = @admin))`);
	const given = accounts.prepare('SELECT 1 FROM households WHERE id = ? AND premium_given_at IS NOT NULL');

	/** Why it has Premium; null when it's Free. */
	function why(id: string): PremiumWhy | null {
		if (admin && isAdmins.get({ id, admin })) return 'admin';
		if (given.get(id)) return 'given';
		return opts.subscription?.(id) ? 'bought' : null;
	}
	const planOf = (id: string): Plan => (why(id) ? 'premium' : 'free');

	return {
		on: !!opts.on,
		why,
		planOf,
		/** The plan as that household's app asks about it (app.ts). */
		household(id: string): HouseholdPlan {
			const limits = () => (opts.on ? PLANS[planOf(id)] : null);
			return {
				now: () => (opts.on ? { plan: planOf(id), why: why(id), subscription: opts.subscription?.(id) ?? null } : null),
				ai() {
					const l = limits();
					return l && { used: opts.usesThisMonth(id), limit: l.aiUses };
				},
				bytes: () => limits()?.bytes ?? null,
				textures: () => limits()?.textures ?? null,
				apps: () => limits()?.apps ?? null,
			};
		},
	};
}
export type Plans = ReturnType<typeof plans>;

/** What a household that's used its month's AI is told. Nothing about buying: the app says that. */
const monthUsed = (limit: number) =>
	`Your family has used its ${limit} AI requests for this month. They start again on the 1st.`;

/**
 * A plan's AI for the month: refused once it's used. Calls still being answered count too, so several at once
 * can't go over; one that fails gives its use back.
 */
export function registerPlanAi(
	app: FastifyInstance,
	plan: HouseholdPlan,
	asksClaude: (req: FastifyRequest) => boolean,
) {
	let asking = 0;
	app.addHook('preHandler', async (req, reply) => {
		if (!asksClaude(req)) return;
		const ai = plan.ai();
		if (!ai) return;
		if (ai.used >= ai.limit)
			return reply.code(402).send({ error: monthUsed(ai.limit), premium: plan.now()?.plan === 'free' });
		if (ai.used + asking >= ai.limit)
			return reply.code(429).send({ error: 'One moment: your last one is still being worked on.' });
		asking++;
		let held = true;
		reply.raw.once('close', () => {
			if (held) asking--;
			held = false;
		});
	});
}

/** The plan and what's used of it, for grown-ups: a kid's device, or the wall while it's locked, isn't told. */
export function registerPlan(
	app: FastifyInstance,
	plan: HouseholdPlan | undefined,
	space: { used(): number; most(): number },
) {
	app.get('/api/plan', async (req, reply): Promise<PlanAnswer | undefined> => {
		if (req.raw.viewer && !req.raw.viewer.parent)
			return reply.code(403).send({ error: 'Locked: a parent can see this' });
		const now = plan?.now();
		const ai = plan?.ai();
		if (!plan || !now || !ai) return { plan: null };
		return { plan: { ...now, ai, space: { used: space.used(), limit: space.most() }, textures: plan.textures() } };
	});
}
