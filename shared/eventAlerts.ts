// Alerts on events (server/eventAlerts.ts): a few on an event for each grown-up, each so many minutes before it starts,
// every time it repeats. What the routes take and give back, written once.

import { z } from 'zod';

export const DAY_MINUTES = 1440;
/** At most this long before (60 days). */
export const MOST_MINUTES = 60 * DAY_MINUTES;
/** At most this many on an event, each grown-up. */
export const MOST_ALERTS = 5;
export const ALERTS_FULL = `An event can have ${MOST_ALERTS} alerts`;
/** How long before it starts; all day, whole days before (0: on the day), at 8 in the morning. */
export const AlertMinutes = z.int().min(0).max(MOST_MINUTES);

/** One of yours (GET /api/event-alerts): the event's planKey, and how long before. */
export const EventAlert = z.object({ key: z.string(), minutes: AlertMinutes });
/**
 * One change (PUT /api/events/:id/alert): the one at `was` is now at `minutes`. A null `was` adds one; null
 * `minutes` takes it off. With no `was` (older apps, which know of one alert), it's the first they're given.
 */
export const EventAlertInput = z.strictObject({
	minutes: AlertMinutes.nullable(),
	was: AlertMinutes.nullable().optional(),
});

export type EventAlert = z.infer<typeof EventAlert>;
export type EventAlertInput = z.infer<typeof EventAlertInput>;

/** The ones to pick from (anything else is Custom). */
export const TIMED_ALERTS = [0, 5, 10, 15, 30, 60, 120, DAY_MINUTES, 2 * DAY_MINUTES];
export const ALL_DAY_ALERTS = [0, DAY_MINUTES, 2 * DAY_MINUTES, 7 * DAY_MINUTES];

/** For an event that's become all day: whole days. */
export const wholeDays = (minutes: number) => Math.floor(minutes / DAY_MINUTES) * DAY_MINUTES;

/** Minutes as the biggest unit they come out even in: 120 is 2 hours. */
export function inUnits(minutes: number): { amount: number; unit: 'minute' | 'hour' | 'day' | 'week' } {
	if (minutes && minutes % (7 * DAY_MINUTES) === 0) return { amount: minutes / (7 * DAY_MINUTES), unit: 'week' };
	if (minutes && minutes % DAY_MINUTES === 0) return { amount: minutes / DAY_MINUTES, unit: 'day' };
	if (minutes && minutes % 60 === 0) return { amount: minutes / 60, unit: 'hour' };
	return { amount: minutes, unit: 'minute' };
}

const count = (minutes: number) => {
	const { amount, unit } = inUnits(minutes);
	return `${amount} ${unit}${amount === 1 ? '' : 's'}`;
};

/** "At time of event", "On the day (8 AM)", "15 minutes before". */
export const alertLabel = (minutes: number, allDay: boolean) =>
	minutes ? `${count(minutes)} before${allDay ? ' (8 AM)' : ''}` : allDay ? 'On the day (8 AM)' : 'At time of event';

/** For the alert itself: "Now", "Today", "In 15 minutes". */
export const alertWhen = (minutes: number, allDay: boolean) =>
	minutes ? (allDay && minutes === DAY_MINUTES ? 'Tomorrow' : `In ${count(minutes)}`) : allDay ? 'Today' : 'Now';

/** What turns one set of alerts into another, a change at a time. */
export function alertChanges(from: number[], to: number[]): { was: number | null; minutes: number | null }[] {
	const gone = from.filter((m) => !to.includes(m));
	const added = to.filter((m) => !from.includes(m));
	return Array.from({ length: Math.max(gone.length, added.length) }, (_, i) => ({
		was: gone[i] ?? null,
		minutes: added[i] ?? null,
	}));
}
