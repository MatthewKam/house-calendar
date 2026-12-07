// What each plan gives a household (server/plans.ts says which one it's on).

import { SMART_FEATURES } from './limits.ts';

export type Plan = 'free' | 'premium';

const MB = 1024 ** 2;

export const PLANS = {
	free: {
		/** Answers from AI in a calendar month (UTC), all its features together. */
		aiUses: 5,
		/** What its photos, videos and recipe pictures may take. */
		bytes: 100 * MB,
		/** The textures it can pick (lib/texture.ts); null: all. */
		textures: ['canvas'] as readonly string[] | null,
		/** Apps synced into its calendar (calendarApps.ts). */
		apps: 5,
	},
	premium: { aiUses: 25, bytes: 1024 * MB, textures: null, apps: 15 },
} as const satisfies Record<Plan, { aiUses: number; bytes: number; textures: readonly string[] | null; apps: number }>;

/** Why a household has Premium: the admin's own, given by the admin, or bought. */
export type PremiumWhy = 'admin' | 'given' | 'bought';

/** Premium's subscriptions in App Store Connect. Their prices are Apple's to say (ios/App/App/Purchases.swift). */
export const PRODUCTS = ['com.sprigfamily.app.premium.monthly', 'com.sprigfamily.app.premium.yearly'] as const;
export type Product = (typeof PRODUCTS)[number];
export const isYearly = (p: string) => p.endsWith('.yearly');

/** A subscription that's giving a household Premium. */
export interface Subscription {
	product: Product;
	/** Paid up to then (longer when Apple gives time to fix a payment). */
	until: string;
	/** It renews then; else it ends. */
	renews: boolean;
	/** The last payment didn't go through: Apple is trying again. */
	paymentProblem: boolean;
}

/** A household's plan as it stands: what it's used of each thing, and how much it has. */
export interface PlanNow {
	plan: Plan;
	/** Why it has Premium; null when it's Free. */
	why: PremiumWhy | null;
	subscription: Subscription | null;
	ai: { used: number; limit: number };
	space: { used: number; limit: number };
	textures: readonly string[] | null;
}

/** GET /api/plan, for grown-ups: null while plans are off. */
export interface PlanAnswer {
	plan: PlanNow | null;
}

export const planName = (p: Plan) => (p === 'premium' ? 'Premium' : 'Free');

/** "3 of 5 left this month for Say it, flyers…". Never "AI" (shared/limits.ts). */
export const aiLeftText = ({ used, limit }: PlanNow['ai']) =>
	`${Math.max(0, limit - used)} of ${limit} left this month for ${SMART_FEATURES}`;

/** A texture ('' for none) can be picked on a plan with these, or kept when it's the one worn now. */
export const canWear = (texture: string, textures: readonly string[] | null | undefined, worn: string) =>
	!textures || texture === '' || texture === worn || textures.includes(texture);
