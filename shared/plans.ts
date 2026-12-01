// What each plan gives a household (server/plans.ts says which one it's on).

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
	},
	premium: { aiUses: 25, bytes: 1024 * MB, textures: null },
} as const satisfies Record<Plan, { aiUses: number; bytes: number; textures: readonly string[] | null }>;

/** Why a household has Premium: the admin's own, or given by the admin. (Bought comes with Apple's purchases.) */
export type PremiumWhy = 'admin' | 'given';
