// Badges (server/badges.ts): the grown-up's reminders that have gone off and wait for them, counted for the
// iPhone app's icon and the tabs where each is dealt with. What the routes take and give back, written once.

import { z } from 'zod';

/** GET /api/badges: list reminders due and not ticked (Lists), tasks past their alert and not done (Tasks),
    and the events whose alert has gone off and that haven't been seen since (Today). */
export const Badges = z.object({
	lists: z.int().min(0),
	tasks: z.int().min(0),
	/** The events' ids: Today and the event's sheet note them seen. */
	events: z.array(z.string()),
	/** All of them: the app icon's number. */
	total: z.int().min(0),
});
export type Badges = z.infer<typeof Badges>;

/** POST /api/badges/seen: events just seen (shown on Today, or opened). */
export const BadgesSeen = z.strictObject({ eventIds: z.array(z.string().max(200)).max(500) });
export type BadgesSeen = z.infer<typeof BadgesSeen>;

/** Nothing waiting (kids, the wall, a signed-out device). */
export const NO_BADGES: Badges = { lists: 0, tasks: 0, events: [], total: 0 };
