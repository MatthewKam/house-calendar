// Reminders on special days, any one day or an event (server/specialReminders.ts): what the routes take
// and give back, written once.

import { z } from 'zod';
import { addDayKey, dayKey, fromDayKey } from './days.ts';
import { PlanKey } from './dayPlans.ts';
import { Before, MOST, ReminderInput, UNITS, type Unit } from './remindBefore.ts';

export { Before, MOST, ReminderInput, UNITS, type Unit };

/** A reminder (GET /api/special-reminders gives yours, and those one grown-up set for another). */
export const SpecialReminder = z.object({
	id: z.string(),
	key: z.string(),
	/** How long before; null: on the day (at 8 in the morning). */
	before: Before.nullable(),
	/** What to do then ("Pick up a present"), or nothing: just the reminder. */
	note: z.string().nullable(),
	/** When that day (HH:MM); null: 8 in the morning. */
	time: z.string().nullable(),
	/** With what's left of the event's pack list. */
	pack: z.boolean(),
	/** One thing on that list; null: all of it. */
	itemId: z.string().nullable(),
	/** Whose it is, and who set it when that's someone else. */
	memberId: z.string().nullable(),
	setBy: z.string().nullable(),
	/** Yours. The others are ones a grown-up set for another, which every grown-up sees. */
	mine: z.boolean(),
});

/** A new one (POST /api/special-reminders); DELETE /api/special-reminders/:id takes one off. */
export const SpecialReminderNew = z.strictObject({
	key: PlanKey,
	name: z.string().min(1).max(200),
	...ReminderInput.shape,
});

export type SpecialReminder = z.infer<typeof SpecialReminder>;
export type SpecialReminderNew = z.infer<typeof SpecialReminderNew>;

const count = (n: number, unit: Unit) => `${n} ${unit}${n > 1 ? 's' : ''}`;

/** "On the day", "1 day before", "3 weeks before", "2 hours before". */
export const beforeLabel = (before: Before | null) =>
	before ? `${count(before.amount, before.unit)} before` : 'On the day';

/** Reminders by the day come at this hour, on each phone's own clock. */
export const REMIND_HOUR = 8;

/** For an alert: "today", "tomorrow", "in a week", "in 3 months", "in 2 hours". */
export function inLabel(before: Before | null) {
	if (!before) return 'today';
	const { amount, unit } = before;
	if (amount === 1) return unit === 'day' ? 'tomorrow' : `in ${unit === 'hour' ? 'an' : 'a'} ${unit}`;
	return `in ${count(amount, unit)}`;
}

/** The day a reminder comes on, for a day (YYYY-MM-DD); hours before come on the day itself. */
export function remindDay(day: string, before: Before | null) {
	if (!before || before.unit === 'hour') return day;
	if (before.unit !== 'month') return addDayKey(day, -before.amount * (before.unit === 'week' ? 7 : 1));
	// Months back, on the same date (the 31st becomes the month's last day).
	const d = fromDayKey(day);
	const back = new Date(d.getFullYear(), d.getMonth() - before.amount, 1);
	const last = new Date(back.getFullYear(), back.getMonth() + 1, 0).getDate();
	return dayKey(new Date(back.getFullYear(), back.getMonth(), Math.min(d.getDate(), last)));
}

/** What a reminder's on: its day (YYYY-MM-DD), and an event's start when it has a time. */
export interface RemindOn {
	day: string;
	start?: string;
}

/** Whether a reminder that long before is still to come, by this device's clock. */
export function stillAhead(before: Before | null, { day, start }: RemindOn, now: Date, time: string | null = null) {
	if (before?.unit === 'hour') return !!start && Date.parse(start) - before.amount * 3_600_000 > now.getTime();
	return remindAt(before, day, time) > now;
}

/** When a reminder by the day comes, on this device's clock. */
function remindAt(before: Before | null, day: string, time: string | null) {
	const at = fromDayKey(remindDay(day, before));
	const [h, m] = time ? time.split(':').map(Number) : [REMIND_HOUR, 0];
	at.setHours(h, m);
	return at;
}

/** Whether a reminder at a time that's been picked would come once the event's begun. */
export const afterStart = (before: Before | null, { day, start }: RemindOn, time: string | null) =>
	!!time && !!start && before?.unit !== 'hour' && remindAt(before, day, time).getTime() >= Date.parse(start);

/**
 * The reminder a one-off day or event's form opens on: the day before, else on the day, else an hour
 * before. Undefined when none is still to come (nothing more can be added).
 */
export function firstAhead(on: RemindOn, now: Date): Before | null | undefined {
	if (on.start && Date.parse(on.start) <= now.getTime()) return undefined;
	const choices: (Before | null)[] = [{ amount: 1, unit: 'day' }, null, { amount: 1, unit: 'hour' }];
	return choices.find((b) => stillAhead(b, on, now));
}

/** Whether a day (YYYY-MM-DD) is over everywhere: the last time zone (UTC-12) is past its end. */
export const overEverywhere = (day: string, now: Date) =>
	Date.parse(`${day}T00:00:00Z`) + 36 * 3_600_000 <= now.getTime();
