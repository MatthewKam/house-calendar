// How long before something a reminder comes, and one to add: apart from specialReminders.ts so a new
// event (events.ts) can bring its own.

import { z } from 'zod';

/** How long before: a number of hours (an event with a time only), days, weeks or months. */
export const UNITS = ['hour', 'day', 'week', 'month'] as const;
export type Unit = (typeof UNITS)[number];
/** The most of each (the server looks this far ahead). */
export const MOST: Record<Unit, number> = { hour: 48, day: 60, week: 12, month: 12 };
export const Before = z.object({ amount: z.int().min(1).max(60), unit: z.enum(UNITS) });
export type Before = z.infer<typeof Before>;

/** A reminder to add: when, and what to do then. */
export const ReminderInput = z.strictObject({
	before: Before.nullable(),
	note: z.string().trim().max(200).nullable().optional(),
});
export type ReminderInput = z.infer<typeof ReminderInput>;
