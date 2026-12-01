// Other apps synced into the calendar by their calendar link (server/calendarApps.ts): what the server takes
// and gives back, written once.

import { z } from 'zod';

/** The apps it has steps for; `other` is any calendar link. */
export const AppKind = z.enum(['gamechanger', 'other']);

const link = z.string().min(8).max(2000);
const name = z.string().min(1).max(100);
/** The family's time zone, for events that don't say theirs. */
const timeZone = z.string().min(1).max(64);

/** Reading a link before it's added (POST /api/calendar-apps/check). */
export const AppCheck = z.strictObject({ link, timeZone });
/** Adding an app (POST /api/calendar-apps). memberId: whose it is; null: no one's in particular. */
export const NewApp = z.strictObject({ app: AppKind, name, link, timeZone, memberId: z.string().nullable() });
/** A new name, or a new link when the old one stopped working (PATCH /api/calendar-apps/:id). */
export const AppPatch = z.strictObject({ name, link }).partial();

/** What a link has in it. */
export interface AppFound {
	/** The calendar's own name, when it has one. */
	name: string | null;
	/** Events still to come (a repeating one counts once). */
	upcoming: number;
}

/** An app that's been added. Its link is never sent back. */
export interface CalendarApp {
	id: string;
	app: AppKind;
	name: string;
	/** Its calendar's (shared/calendars.ts), for whose it is; null before its first read. */
	calendarId: string | null;
	memberId: string | null;
	lastSuccess: string | null;
	lastError: string | null;
	/** Events still to come (a repeating one counts once). */
	upcoming: number;
}

/** GET /api/calendar-apps. */
export interface CalendarAppList {
	apps: CalendarApp[];
	/** How many it can have. */
	limit: number;
}

export type AppKind = z.infer<typeof AppKind>;
export type AppCheck = z.infer<typeof AppCheck>;
export type NewApp = z.infer<typeof NewApp>;
export type AppPatch = z.infer<typeof AppPatch>;
