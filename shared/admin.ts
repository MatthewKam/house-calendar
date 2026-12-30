// What the admin page (web/src/components/admin) gets from GET /api/admin/overview (server/hosted/admin.ts).
// Households by number only: no names, emails or anything they put in. The user list (GET /api/admin/users)
// is apart: accounts' names and emails, and how many kids, never the kids' names.

import type { PremiumWhy } from './plans.ts';
import type { AiKind } from './ai.ts';

/** Whose a household is: yours (your own sign-in, or the household from before accounts), one of your test
 *  accounts', App Review's, a site demo, or a real family's (null). */
export type HouseholdTag = 'you' | 'test' | 'review' | 'demo' | null;

export interface AdminHousehold {
	/** Its anonymous number, which stays the same. */
	number: number;
	tag: HouseholdTag;
	createdAt: string;
	guardians: number;
	kids: number;
	devices: { user: number; device: number; wall: number };
	/** Why it has Premium (null: it's Free). */
	premium: PremiumWhy | null;
	/** When any of its devices was last used. */
	lastActive: string | null;
}

/** One household's day: from the usage log (server/usage.ts). */
export interface AdminDay {
	day: string;
	household: number;
	/** Changes made, all kinds. */
	changes: number;
	active: { user: number; device: number; wall: number };
	/** Devices signed in to it that day, all ways. */
	signIns: number;
	/** Pages opened in the app that day, all pages. */
	opened: number;
}

/** Over the last 30 days, by household: sign-ins by way ("email"), or pages opened by page ("recipes"). */
export interface AdminCount {
	name: string;
	household: number;
	count: number;
}

/** The app's pages, as the usage log counts them opening (POST /api/opened). */
export const OPENED_PAGES = [
	'today',
	'calendar',
	'tasks',
	'rewards',
	'lists',
	'photos',
	'recipes',
	'settings',
] as const;
export type OpenedPage = (typeof OPENED_PAGES)[number];

export interface AdminUse {
	/** "POST /api/tasks/:id/done" */
	route: string;
	household: number;
	count: number;
}

/** One household's AI on one day, by kind: from the AI log (server/aiLog.ts). */
export interface AdminAi {
	day: string;
	household: number;
	kind: AiKind;
	/** Answers paid for, and those that could be used (what a plan's limit counts). */
	calls: number;
	uses: number;
	inputTokens: number;
	outputTokens: number;
	/** In millionths of a dollar. */
	costMicros: number;
}

export interface AdminCrash {
	id: string;
	source: 'app' | 'server';
	message: string;
	stack: string | null;
	place: string | null;
	platform: string | null;
	version: string | null;
	device: string | null;
	count: number;
	firstAt: string;
	lastAt: string;
	/** The households that saw it, by number. */
	households: number[];
}

/** One account, in GET /api/admin/users. */
export interface AdminUser {
	name: string;
	/** Every email it signs in with (Google's and Apple's too), lowercase. */
	emails: string[];
	/** Its own tag (by its emails) or the first of its households'. */
	tag: HouseholdTag;
	createdAt: string;
	/** When any of its own sign-ins was last used (not its households' kid devices or walls). */
	lastActive: string | null;
	/** The households it's in, by number, with how many kids each has (never their names). */
	households: { number: number; role: 'guardian' | 'kid'; kids: number }[];
}

/** POST /api/admin/find: the households a guardian with this email is in, as the list shows them. */
export interface AdminFound {
	numbers: number[];
}

export interface AdminOverview {
	/** Whether plans limit anyone yet (PLANS_ON). */
	plansOn: boolean;
	/** The days covered (UTC), oldest first. */
	from: string;
	to: string;
	households: AdminHousehold[];
	/** Accounts made each day (UTC), not counting demos, with the household tag of the one they're in. */
	signUps: { day: string; tag: HouseholdTag }[];
	days: AdminDay[];
	/** Changes over the last 30 days, by route and household. */
	uses: AdminUse[];
	/** Sign-ins over the last 30 days, by way (google, apple, email, passkey, device, wall) and household. */
	signIns: AdminCount[];
	/** Pages opened over the last 30 days, by page and household. */
	opened: AdminCount[];
	/** What AI cost. */
	ai: AdminAi[];
	/** How often each household asked AI in the last 24 hours (failed ones too), and the most it may. */
	aiAsks: { household: number; count: number }[];
	aiPerDay: number;
	crashes: AdminCrash[];
	/** The server's own health, when it's measured (always, once running). */
	health: AdminHealth | null;
}

/** How a figure stands: fine, worth watching, or act now. */
export type HealthLevel = 'ok' | 'warn' | 'bad';

/** One figure in the admin page's server health (server/health.ts says each one's thresholds). */
export interface HealthGauge {
	id: 'memory' | 'disk' | 'data' | 'households' | 'busy' | 'speed' | 'syncs';
	label: string;
	/** The figure: "412 MB of 1 GB". */
	value: string;
	/** What it means, or what's in it. */
	detail: string;
	level: HealthLevel;
}

export interface AdminHealth {
	gauges: HealthGauge[];
	/** The slowest kinds of request over the last hour (waiting-for-a-change ones left out). */
	slowest: { route: string; count: number; maxMs: number; p95Ms: number }[];
	/** When the server started. */
	startedAt: string;
}
