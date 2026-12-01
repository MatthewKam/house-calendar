// Synced calendars, how syncing is going, and the calendar accounts behind them (server/calendars.ts):
// what the server takes and gives back, written once. The server checks requests against these and the
// web app imports their types (types only, so zod stays out of its bundle).

import { z } from 'zod';
import { Repeat } from './repeat.ts';

/**
 * Who sees an event (server/privacy.ts): everyone; busy (others see "Busy" at that time); private
 * (others don't see it).
 */
export const Visibility = z.enum(['everyone', 'busy', 'private']);
/** Where a synced calendar comes from. */
export const Provider = z.enum(['icloud', 'google', 'phone', 'app']);

/** A change to a synced calendar (PATCH /api/calendars/:id): any of these, at least one. */
export const CalendarPatch = z
	.strictObject({
		/** Everyone's events in it are this person's; null lets manual picks and names in titles decide per event. */
		memberId: z.string().nullable(),
		hidden: z.boolean(),
		/** Who sees its events, unless an event says otherwise. */
		visibility: Visibility,
	})
	.partial();

/** Connecting iCloud with an Apple ID and an app-specific password (POST /api/connections/icloud). */
export const ICloudSignIn = z.strictObject({
	appleId: z.string().min(3).max(200),
	password: z.string().min(1).max(100),
});

/** A synced calendar and how it shows on the wall. */
export const SyncedCalendar = z.object({
	id: z.string(),
	provider: Provider,
	name: z.string(),
	/** Its color in Apple Calendar, if any. */
	color: z.string().nullable(),
	memberId: z.string().nullable(),
	hidden: z.boolean(),
	/** Distinct events (a repeating event counts once). */
	events: z.int(),
	/** New events can be added to it from the wall. */
	writable: z.boolean(),
	/** New ones can repeat: iCloud's and Google's, and a phone's whose app can make them. */
	repeats: z.boolean(),
	visibility: Visibility,
	/** A few upcoming titles, to tell same-named calendars apart. */
	sample: z.array(z.string()),
});

/** How calendar syncing is going (GET /api/sync; null when no account is set up). */
export const SyncStatus = z.object({
	provider: Provider,
	/** True while a sync is running. */
	running: z.boolean(),
	lastSuccess: z.string().nullable(),
	lastError: z.string().nullable(),
	calendars: z.int(),
	events: z.int(),
	/** Whether events can be changed on the wall and sent back. */
	canWrite: z.boolean(),
});

/** One person's Google or iCloud calendar account. */
export const Connection = z.object({
	id: z.string(),
	account: z.string(),
	/** Who connected it; null: a wall unlocked by a parent, for no one. */
	memberId: z.string().nullable(),
	connectedAt: z.string(),
	lastSuccess: z.string().nullable(),
	lastError: z.string().nullable(),
	calendars: z.int(),
	/** Synced, but none of its calendars can be changed from the wall (a Google account connected before
	 * Sprig asked to change events: connecting it again fixes that). */
	readOnly: z.boolean().optional(),
});
/** Every calendar account (GET /api/connections); null where that kind is off. */
export const Connections = z.object({
	google: z.array(Connection).nullable(),
	icloud: z.array(Connection).nullable(),
});

/**
 * How far around today a phone sends its events (server/sync.ts keeps the same window for every calendar):
 * from the start of the month this many months back, to the start of the month this many ahead.
 */
export const PHONE_MONTHS = { back: 3, ahead: 13 };
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** An instant: 2026-11-18T17:30:00Z or with an offset. */
const instant = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/);
/** One occurrence of an event on the phone (repeats arrive one per occurrence). */
export const PhoneEvent = z.strictObject({
	/** The phone's calendar it's in (PhoneCalendar.id). */
	calendarId: z.string().min(1).max(200),
	/** The phone's id for the event plus "#<start>" for each occurrence of a repeat. */
	id: z.string().min(1).max(400),
	title: z.string().max(1000),
	allDay: z.boolean(),
	/** Timed: an instant. All-day: YYYY-MM-DD, and the end is the day after the last. */
	start: z.union([instant, day]),
	end: z.union([instant, day]),
	location: z.string().max(1000).nullable(),
	notes: z.string().max(20_000).nullable(),
	/** Timed: the time zone it's kept in (newer app builds). */
	timeZone: z.string().max(64).nullable().optional(),
});
/** A calendar on the phone the person chose to share. */
export const PhoneCalendar = z.strictObject({
	id: z.string().min(1).max(200),
	name: z.string().min(1).max(200),
	/** #rrggbb from the phone's Calendar app. */
	color: z
		.string()
		.regex(/^#[0-9a-fA-F]{6}$/)
		.nullable(),
	/** The account it's in, as the phone names it: "iCloud", "Gmail", "Outlook". */
	account: z.string().max(200),
	/** The phone's default calendar for new events: it's linked to the person, as an iCloud account's main one is. */
	primary: z.boolean(),
	/**
	 * The phone saves changes made in Sprig to it (EventKit; newer app builds). Left out: read-only, changed on
	 * the phone only.
	 */
	writable: z.boolean().optional(),
});
/** How a phone's event repeats, as its form shows it (newer app builds). */
export const PhoneRule = z.strictObject({
	/** null: not for the form (`why`). */
	repeat: Repeat.nullable(),
	/** Why it's the phone's to change: it has guests, it's a day changed on its own, or the form can't show it. */
	why: z.enum(['guests', 'day', 'other']).nullable(),
	repeats: z.boolean(),
});
/** A phone's calendars and their events (PUT /api/phone-calendars/:phone): the whole window, every time. */
export const PhoneSync = z.strictObject({
	/** What to call the phone in Settings: "Matt's iPhone". */
	name: z.string().min(1).max(100),
	calendars: z.array(PhoneCalendar).max(100),
	events: z.array(PhoneEvent).max(20_000),
	/** It can make repeating events (newer app builds). */
	repeats: z.boolean().optional(),
	/** It can change how events repeat too (newer app builds): how those that do are, by the phone's id. */
	rules: z.record(z.string().max(400), PhoneRule).optional(),
	/** Its address with Apple, to wake it with a silent push when a change waits for it (newer app builds). */
	wake: z.strictObject({ token: z.string().regex(/^[0-9a-fA-F]{64,200}$/), sandbox: z.boolean() }).optional(),
});
/**
 * A change made in Sprig for the phone to save with EventKit, handed back when it sends its calendars. The
 * server has already checked it against what the phone sent: the details it changes weren't changed there.
 */
export interface PhoneEdit {
	id: number;
	/** create: a new event in calendarId. update or delete: eventId (one day), or with series, every day. */
	op: 'create' | 'update' | 'delete';
	/** The phone's calendar (PhoneCalendar.id). */
	calendarId: string;
	/** One day: the phone's id for it (PhoneEvent.id). series: the event's own id (before "#"). create: null. */
	eventId: string | null;
	series: boolean;
	/**
	 * create: every detail (title, allDay, start, end, location, notes). update: only those changed. series:
	 * With future: how it repeats from this day on (repeat; null: it stops after it), and whatever else of the
	 * day changes; only 'until': just when it stops. series:
	 * title, location, shiftMs (move every day's start by this much) and durationMs (make every day this long).
	 * Timed starts and ends are instants; all-day ones YYYY-MM-DD, the end the day after the last.
	 */
	changes: Record<string, unknown>;
	/**
	 * Sent back with the result as it came. The phone keeps what it saved (id and version) until the result is
	 * taken, so an edit handed out again (the result never arrived) isn't saved twice.
	 */
	version: string;
}
/** What the phone did with each edit (POST /api/phone-calendars/:phone/edits). */
export const PhoneEditResults = z.strictObject({
	results: z
		.array(
			z.strictObject({
				id: z.int(),
				version: z.string().max(20_000),
				saved: z.boolean(),
				/** A new event: the phone's id for it, as PhoneEvent.id would give it. */
				eventId: z.string().min(1).max(400).optional(),
				/** Why it couldn't be saved. */
				error: z.string().max(500).optional(),
			}),
		)
		.max(500),
});
/** A phone sending its calendars (GET /api/phone-calendars). */
export const Phone = z.object({
	id: z.string(),
	memberId: z.string(),
	name: z.string(),
	lastSync: z.string(),
	calendars: z.int(),
});

export type Visibility = z.infer<typeof Visibility>;
export type CalendarPatch = z.infer<typeof CalendarPatch>;
export type ICloudSignIn = z.infer<typeof ICloudSignIn>;
export type SyncedCalendar = z.infer<typeof SyncedCalendar>;
export type SyncStatus = z.infer<typeof SyncStatus>;
export type Connection = z.infer<typeof Connection>;
export type Connections = z.infer<typeof Connections>;
export type PhoneEvent = z.infer<typeof PhoneEvent>;
export type PhoneCalendar = z.infer<typeof PhoneCalendar>;
export type PhoneRule = z.infer<typeof PhoneRule>;
export type PhoneSync = z.infer<typeof PhoneSync>;
export type PhoneEditResults = z.infer<typeof PhoneEditResults>;
export type Phone = z.infer<typeof Phone>;
