import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Viewer } from './auth.ts';
import type { DB } from './db.ts';
import { eventAccess } from './privacy.ts';
import { schemaOf } from './schemas.ts';
import { addDayKey } from '../shared/days.ts';
import { DAY_MINUTES, EventAlertInput, MOST_MINUTES, type EventAlert } from '../shared/eventAlerts.ts';
import { atLocal } from '../shared/prepTimes.ts';

// Alerts on events: a grown-up picks how long before an event their phone says so (the form's Alert: at
// its time, 15 minutes before, a day before). Theirs alone, one per event, every time it repeats, kept by
// the event's planKey. push.ts sends them. Apart from reminders (specialReminders.ts), which say what to do.

const KEY = `'series:' || calendar_id || ':' || COALESCE(series_id, id)`;
/** An all-day event's come at this hour, on each phone's own clock. */
const DAY_HOUR = 8;
/** One missed by longer than this (the server was off, or it was set late) isn't sent. */
const LATE_MS = 10 * 60_000;

/** Sets someone's alert on an event (null: none). False: there's no such event. */
export function setEventAlert(db: DB, memberId: string | null, eventId: string, minutes: number | null) {
	const ev = db.prepare(`SELECT ${KEY} AS key FROM events WHERE id = ?`).get(eventId) as { key: string } | undefined;
	if (!ev) return false;
	if (minutes === null)
		db.prepare('DELETE FROM event_alerts WHERE member_id = ? AND key = ?').run(memberId ?? '', ev.key);
	else
		db.prepare(
			`INSERT INTO event_alerts (member_id, key, minutes) VALUES (?, ?, ?)
       ON CONFLICT (member_id, key) DO UPDATE SET minutes = excluded.minutes`,
		).run(memberId ?? '', ev.key, minutes);
	return true;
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

/** Someone's alerts due just now, in a time zone (all-day events go by its days). */
export function alertsDue(db: DB, memberId: string | null, timeZone: string, now: Date): DueAlert[] {
	const t = now.getTime();
	const rows = db
		.prepare(
			`SELECT e.id AS eventId, a.key, e.title, e.location, e.start, e.all_day, a.minutes
       FROM event_alerts a JOIN events e ON a.key = 'series:' || e.calendar_id || ':' || COALESCE(e.series_id, e.id)
       WHERE a.member_id = ? AND e.sync_state != 'pending_delete' AND e.start >= ? AND e.start < ?`,
		)
		.all(
			memberId ?? '',
			new Date(t - 2 * DAY_MINUTES * 60_000).toISOString().slice(0, 10),
			new Date(t + MOST_MINUTES * 60_000 + 2 * DAY_MINUTES * 60_000).toISOString(),
		) as (Omit<DueAlert, 'allDay'> & { all_day: number })[];
	// Guardians only set them; what they can't see any more (made private since) isn't sent.
	const viewer = { role: 'guardian', memberId } as Viewer;
	return rows
		.filter((r) => {
			const at = r.all_day
				? atLocal(addDayKey(r.start, -Math.floor(r.minutes / DAY_MINUTES)), DAY_HOUR, timeZone)
				: Date.parse(r.start) - r.minutes * 60_000;
			return at <= t && t - at < LATE_MS;
		})
		.filter((r) => !memberId || eventAccess(db, viewer, r.eventId) === 'full')
		.map(({ all_day, ...r }) => ({ ...r, allDay: !!all_day }));
}

export function registerEventAlerts(app: FastifyInstance, db: DB) {
	/** Whose they are: the signed-in grown-up (on your own machine with no sign-in, everyone's are one). */
	const mine = (req: FastifyRequest) => req.raw.viewer?.memberId ?? null;

	app.get(
		'/api/event-alerts',
		async (req): Promise<EventAlert[]> =>
			db.prepare('SELECT key, minutes FROM event_alerts WHERE member_id = ?').all(mine(req) ?? '') as EventAlert[],
	);

	// The privacy guard (privacy.ts) has checked they can see the event.
	app.put<{ Params: { id: string }; Body: EventAlertInput }>(
		'/api/events/:id/alert',
		{ schema: { body: schemaOf(EventAlertInput) } },
		async (req, reply) => {
			const viewer = req.raw.viewer;
			if (viewer && viewer.role !== 'guardian') return reply.code(403).send({ error: 'Alerts are for grown-ups' });
			if (!setEventAlert(db, mine(req), req.params.id, req.body.minutes))
				return reply.code(404).send({ error: 'Event not found' });
			return reply.code(204).send();
		},
	);
}
