import type { FastifyInstance } from 'fastify';
import type { DB } from './db.ts';
import { kidIds } from './privacy.ts';
import { taskAlertsDue } from './taskAlerts.ts';
import { eventsUnseen, seeEvents } from './eventAlerts.ts';
import { atLocal } from '../shared/prepTimes.ts';
import { schemaOf } from './schemas.ts';
import { Badges, BadgesSeen, NO_BADGES } from '../shared/badges.ts';

// Badges: a grown-up's reminders that have gone off and still wait for them, as the iPhone app's icon number
// (push.ts sends it with each alert, and on its own when it changes) and on the tabs where each is dealt with:
// - Lists: reminders on Sprig's lists that have come due and aren't ticked;
// - Tasks: tasks with an alert time that has passed and aren't done (a repeating one's today);
// - Today: events whose alert has gone off and that they haven't seen since (on Today, or opened), until
//   the event is over.
// Whose they are follows the alerts': someone's own, and a kid's, the household's or anyone's to every grown-up.

/** A reminder with a day but no time comes due at this hour (as its alert does, push.ts). */
const DAY_HOUR = 8;

/** Someone's badges now (`memberId` null: your own machine, with no sign-in: everyone's). */
export function badgesFor(db: DB, memberId: string | null, timeZone: string, now = new Date()): Badges {
	const t = now.getTime();
	const kids = kidIds(db);
	const items = db.prepare('SELECT due, member_id FROM list_items WHERE done = 0 AND due IS NOT NULL').all() as {
		due: string;
		member_id: string | null;
	}[];
	const lists = items.filter(
		(i) =>
			(!memberId || !i.member_id || i.member_id === memberId || kids.has(i.member_id)) &&
			(i.due.length === 10 ? atLocal(i.due, DAY_HOUR, timeZone) : Date.parse(i.due)) <= t,
	).length;
	const tasks = taskAlertsDue(db, { member_id: memberId, time_zone: timeZone }, now, kids, true).length;
	const events = eventsUnseen(db, memberId, timeZone, now);
	return { lists, tasks, events, total: lists + tasks + events.length };
}

const realZone = (tz: string) => {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: tz });
		return true;
	} catch {
		return false;
	}
};

/** `seen`: after events are noted seen, so the iPhone's icon follows straight away (push.ts). */
export function registerBadges(app: FastifyInstance, db: DB, seen?: (memberId: string | null) => void) {
	// Grown-ups' only: kids and the wall have none.
	const whose = (viewer: { role: string; memberId: string | null } | undefined) =>
		viewer ? (viewer.role === 'guardian' ? viewer.memberId : undefined) : null;

	app.get<{ Querystring: { timeZone?: string } }>('/api/badges', async (req): Promise<Badges> => {
		const memberId = whose(req.raw.viewer);
		if (memberId === undefined) return NO_BADGES;
		const tz = req.query.timeZone && realZone(req.query.timeZone) ? req.query.timeZone : 'UTC';
		return badgesFor(db, memberId, tz);
	});

	app.post<{ Body: BadgesSeen }>('/api/badges/seen', { schema: { body: schemaOf(BadgesSeen) } }, async (req, reply) => {
		const memberId = whose(req.raw.viewer);
		if (memberId === undefined) return reply.code(204).send();
		seeEvents(db, memberId, req.body.eventIds);
		seen?.(memberId);
		return reply.code(204).send();
	});
}
