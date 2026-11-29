// How a new event repeats (events.ts, server/providers/repeat.ts): what the form sends, written once.

import { z } from 'zod';

export const FREQS = ['daily', 'weekly', 'monthly', 'yearly'] as const;
export type Freq = (typeof FREQS)[number];

export const Repeat = z.strictObject({
	freq: z.enum(FREQS),
	/** Every this many days, weeks, months or years. */
	every: z.int().min(1).max(99),
	/** Weekly: the days of the week (0 is Sunday), the day it starts among them. Left out: just that day. */
	days: z.array(z.int().min(0).max(6)).min(1).max(7).optional(),
	/** The last day it can be on (YYYY-MM-DD); left out, it never ends. */
	until: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.optional(),
	/** Whose clock it keeps to ("America/Los_Angeles"), so it stays at 5:30 when the clocks change. */
	timeZone: z.string().max(60),
});
export type Repeat = z.infer<typeof Repeat>;

/** The day of the week (0 is Sunday) of YYYY-MM-DD. */
export const weekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay();
