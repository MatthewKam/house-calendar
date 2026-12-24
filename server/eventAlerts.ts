import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Viewer } from './auth.ts';
import type { DB } from './db.ts';
import { eventAccess } from './privacy.ts';
import { schemaOf } from './schemas.ts';
import { addDayKey, dayIn } from '../shared/days.ts';
import {
	ALERTS_FULL,
	DAY_MINUTES,
	EventAlertInput,
	MOST_ALERTS,
	MOST_MINUTES,
	wholeDays,
	type EventAlert,
} from '../shared/eventAlerts.ts';
import { atLocal } from '../shared/prepTimes.ts';

// Alerts on events: a grown-up picks how long before an event their phone says so (the form's Alert: at
// its time, 15 minutes before, a day before). Theirs alone, a few on each event, every time it repeats, kept
// by the event's planKey. push.ts sends them. Apart from reminders (specialReminders.ts), which say what to do.

const KEY = `'series:' || calendar_id || ':' || COALESCE(series_id, id)`;
/** An all-day event's come at this hour, on each phone's own clock. */
const DAY_HOUR = 8;
/** One missed by longer than this (the server was off, or it was set late) isn't sent. */
const LATE_MS = 10 * 60_000;

/** Someone's, the longest before first (the one an older app shows, and changes). */
const ORDER = 'ORDER BY minutes DESC';

/** Makes one change to someone's alerts on an event (EventAlertInput). */
export function setEventAlert(
	db: DB,
	memberId: string | null,
	eventId: string,
	{ minutes, was }: EventAlertInput,
): 'ok' | 'gone' | 'full' {
	const ev = db.prepare(`SELECT ${KEY} AS key FROM events WHERE id = ?`).get(eventId) as { key: string } | undefined;
	if (!ev) return 'gone';
	const who = memberId ?? '';
	return db.transaction(() => {
		const there = db
			.prepare(`SELECT minutes FROM event_alerts WHERE member_id = ? AND key = ? ${ORDER}`)
			.pluck()
			.all(who, ev.key) as number[];
		const old = was === undefined ? (there[0] ?? null) : was;
		const left = there.filter((m) => m !== old);
		if (minutes !== null && !left.includes(minutes) && left.length >= MOST_ALERTS) return 'full';
		db.prepare('DELETE FROM event_alerts WHERE member_id = ? AND key = ? AND minutes = ?').run(who, ev.key, old);
		if (minutes !== null)
			db.prepare('INSERT OR IGNORE INTO event_alerts (member_id, key, minutes) VALUES (?, ?, ?)').run(
				who,
				ev.key,
				minutes,
			);
		return 'ok';
	})();
}

export interface DueAlert {
	eventId: string;
	key: string;
	title: string;
	location: string | null;
	start: string;
	allDay: boolean;
	minutes: number;
}

/** Someone's alerts that have gone off by `now` (each with when), in a time zone (all-day events go by its days). */
function alertsBy(db: DB, memberId: string | null, timeZone: string, now: Date) {
	const t = now.getTime();
	const rows = db
		.prepare(
			`SELECT e.id AS eventId, a.key, e.title, e.location, e.start, e.end, e.all_day, a.minutes
       FROM event_alerts a JOIN events e ON a.key = 'series:' || e.calendar_id || ':' || COALESCE(e.series_id, e.id)
       WHERE a.member_id = ? AND e.sync_state != 'pending_delete' AND e.start >= ? AND e.start < ?`,
		)
		.all(
			memberId ?? '',
			new Date(t - 2 * DAY_MINUTES * 60_000).toISOString().slice(0, 10),
			new Date(t + MOST_MINUTES * 60_000 + 2 * DAY_MINUTES * 60_000).toISOString(),
		) as (Omit<DueAlert, 'allDay'> & { all_day: number; end: string })[];
	// Guardians only set them; what they can't see any more (made private since) isn't sent.
	const viewer = { role: 'guardian', memberId } as Viewer;
	return (
		rows
			.map((r) => ({
				...r,
				at: r.all_day
					? atLocal(addDayKey(r.start, -Math.floor(r.minutes / DAY_MINUTES)), DAY_HOUR, timeZone)
					: Date.parse(r.start) - r.minutes * 60_000,
			}))
			.filter((r) => r.at <= t)
			.filter((r) => !memberId || eventAccess(db, viewer, r.eventId) === 'full')
			.map(({ all_day, ...r }) => ({ ...r, allDay: !!all_day, minutes: all_day ? wholeDays(r.minutes) : r.minutes }))
			// Made all day since: ones within the same day are one.
			.filter((r, i, all) => all.findIndex((x) => x.eventId === r.eventId && x.minutes === r.minutes) === i)
	);
}

/** Someone's alerts due just now, in a time zone (all-day events go by its days). */
export function alertsDue(db: DB, memberId: string | null, timeZone: string, now: Date): DueAlert[] {
	return alertsBy(db, memberId, timeZone, now)
		.filter((r) => now.getTime() - r.at < LATE_MS)
		.map(({ at: _at, end: _end, ...r }) => r);
}

/**
 * The events whose alerts have gone off for someone and that they haven't seen since (on Today, or opened:
 * event_seen), until the event is over: the badge's (badges.ts).
 */
export function eventsUnseen(db: DB, memberId: string | null, timeZone: string, now: Date): string[] {
	const t = now.getTime();
	const today = dayIn(timeZone)(now.toISOString());
	const seen = new Map(
		(
			db.prepare('SELECT event_id, seen_at FROM event_seen WHERE member_id = ?').all(memberId ?? '') as {
				event_id: string;
				seen_at: string;
			}[]
		).map((r) => [r.event_id, Date.parse(r.seen_at)]),
	);
	const out = new Set<string>();
	for (const r of alertsBy(db, memberId, timeZone, now)) {
		const over = r.allDay ? r.end <= today : Date.parse(r.end) <= t;
		if (!over && (seen.get(r.eventId) ?? -Infinity) < r.at) out.add(r.eventId);
	}
	return [...out];
}

/** Notes that someone has seen these events just now. */
export function seeEvents(db: DB, memberId: string | null, eventIds: string[], now = new Date()) {
	const put = db.prepare(
		`INSERT INTO event_seen (member_id, event_id, seen_at) VALUES (?, ?, ?)
    ON CONFLICT (member_id, event_id) DO UPDATE SET seen_at = excluded.seen_at`,
	);
	db.transaction(() => eventIds.forEach((id) => put.run(memberId ?? '', id, now.toISOString())))();
}

export function registerEventAlerts(app: FastifyInstance, db: DB) {
	/** Whose they are: the signed-in grown-up (on your own machine with no sign-in, everyone's are one). */
	const mine = (req: FastifyRequest) => req.raw.viewer?.memberId ?? null;

	app.get(
		'/api/event-alerts',
		async (req): Promise<EventAlert[]> =>
			db
				.prepare(`SELECT key, minutes FROM event_alerts WHERE member_id = ? ${ORDER}`)
				.all(mine(req) ?? '') as EventAlert[],
	);

	// The privacy guard (privacy.ts) has checked they can see the event.
	app.put<{ Params: { id: string }; Body: EventAlertInput }>(
		'/api/events/:id/alert',
		{ schema: { body: schemaOf(EventAlertInput) } },
		async (req, reply) => {
			const viewer = req.raw.viewer;
			if (viewer && viewer.role !== 'guardian') return reply.code(403).send({ error: 'Alerts are for grown-ups' });
			const done = setEventAlert(db, mine(req), req.params.id, req.body);
			if (done === 'gone') return reply.code(404).send({ error: 'Event not found' });
			if (done === 'full') return reply.code(409).send({ error: ALERTS_FULL });
			return reply.code(204).send();
		},
	);
}
