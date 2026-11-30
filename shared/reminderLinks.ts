// Sprig lists kept the same as a list in someone's iPhone Reminders (server/reminderLinks.ts): what the
// server takes and gives back, written once. The server checks requests against these and the web app
// imports their types (types only, so zod stays out of its bundle).

import { z } from 'zod';

/** Links a Sprig list to a Reminders list on this phone (POST /api/lists/:id/reminders). */
export const NewReminderLink = z.strictObject({
	phone: z.string().min(1).max(100),
	/** What to call the phone: "Matt's iPhone". */
	phoneName: z.string().min(1).max(100),
	/** The Reminders list: the phone's own id for it, and its name. */
	calendarId: z.string().min(1).max(200),
	calendarName: z.string().min(1).max(300),
});

/** A reminder as the phone has it. */
export const PhoneReminder = z.strictObject({
	/** The phone's id for it (calendarItemIdentifier). */
	id: z.string().min(1).max(400),
	title: z.string().max(5_000),
	done: z.boolean(),
	/** YYYY-MM-DD (any time that day) or an instant; null: whenever. */
	due: z.string().max(40).nullable(),
	/** Reminders itself alerts at its time, so Sprig doesn't on this phone. */
	alarm: z.boolean(),
	/** When it was last changed there (an instant), if the phone knows. */
	changedAt: z.string().max(40).nullable(),
});
/** One linked list, all of it: every open reminder, and those ticked in the last 60 days. */
export const PhoneReminderList = z.strictObject({
	listId: z.string().min(1).max(100),
	items: z.array(PhoneReminder).max(10_000),
});
/** A phone's linked lists (PUT /api/phone-reminders/:phone). One left out stays as it is. */
export const PhoneReminderSync = z.strictObject({
	lists: z.array(PhoneReminderList).max(100),
	/** Linked lists it couldn't read, and why: Reminders is off for Sprig, or the list isn't there. */
	lost: z.array(z.strictObject({ listId: z.string().max(100), why: z.enum(['access', 'list']) })).max(100),
	/** Its address with Apple, to wake it with a silent push when a change waits for it. */
	wake: z.strictObject({ token: z.string().regex(/^[0-9a-fA-F]{64,200}$/), sandbox: z.boolean() }).optional(),
});

/** A change made in Sprig, for the phone to save with EventKit. */
export interface ReminderEdit {
	/** Which item (sent back with the result). */
	id: string;
	op: 'add' | 'update' | 'delete';
	calendarId: string;
	/** The phone's id for it; add: null. */
	reminderId: string | null;
	/** add: all three. update: only those changed; with a new due, its own timed alarms go. delete: none. */
	changes: { title?: string; done?: boolean; due?: string | null };
	/** Sent back with the result as it came. */
	version: string;
}
/** What the phone did with each edit (POST /api/phone-reminders/:phone/edits). */
export const ReminderEditResults = z.strictObject({
	results: z
		.array(
			z.strictObject({
				id: z.string().max(100),
				version: z.string().max(2_000),
				ok: z.boolean(),
				/** The phone's id for the reminder; needed for an add. */
				reminderId: z.string().min(1).max(400).nullable(),
			}),
		)
		.max(20_000),
});

/** A link as the server gives it back (GET /api/reminder-links). */
export interface ReminderLink {
	listId: string;
	phone: string;
	phoneName: string;
	memberId: string;
	calendarId: string;
	calendarName: string;
	/** When the phone last sent it; null: not yet. */
	lastSync: string | null;
	/** Why it has stopped, or null. */
	lost: 'access' | 'list' | null;
}
/** The answer to a phone's lists: what to save, and the links it still has here. */
export interface PhoneReminderAnswer {
	edits: ReminderEdit[];
	links: ReminderLink[];
}

export type NewReminderLink = z.infer<typeof NewReminderLink>;
export type PhoneReminder = z.infer<typeof PhoneReminder>;
export type PhoneReminderSync = z.infer<typeof PhoneReminderSync>;
export type ReminderEditResults = z.infer<typeof ReminderEditResults>;
