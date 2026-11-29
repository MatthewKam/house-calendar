import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import { schemaOf } from './schemas.ts';
import { addDayKey } from '../shared/days.ts';
import { dateOfKey } from '../shared/dayPlans.ts';
import { birthdays, specialDaysBetween, specialEvent, type SpecialDay } from '../shared/specialDays.ts';
import {
	MOST,
	type ReminderInput,
	SpecialReminderNew,
	overEverywhere,
	remindDay,
	type Before,
	type SpecialReminder,
	type Unit,
} from '../shared/specialReminders.ts';

// Reminders on special days: a grown-up taps one on Today (Mom's birthday, Thanksgiving, an event
// marked special) and adds reminders, each with when (on the day, days or weeks before) and what to do
// then ("Pick up a present", "Get flowers"). They're theirs alone, and come round every year. Any one
// day of the calendar takes them too (its key is date:YYYY-MM-DD), just the once, and so does an event
// (series:…), every time it repeats, also hours before it starts. Each is on the day, or some hours, days,
// weeks or months before. push.ts sends them, at 8 in the morning on each phone's own clock (or those
// hours before).

interface Row {
	id: string;
	member_id: string | null;
	key: string;
	name: string;
	amount: number | null;
	unit: Unit | null;
	note: string | null;
	created_at: string;
}

/** The special days from one day to another (YYYY-MM-DD): holidays, birthdays and events marked special. */
export function specialDaysOn(db: DB, from: string, to: string, dayOf: (start: string) => string): SpecialDay[] {
	const people = db.prepare('SELECT id, name, birthdate FROM members').all() as {
		id: string;
		name: string;
		birthdate: string | null;
	}[];
	const events = (
		db
			.prepare(
				`SELECT e.title, e.start, e.all_day FROM events e
      WHERE EXISTS (SELECT 1 FROM event_special s WHERE s.calendar_id = e.calendar_id AND s.series_key = COALESCE(e.series_id, e.id))
      AND e.sync_state != 'pending_delete' AND e.start >= ? AND e.start < ?`,
			)
			.all(addDayKey(from, -1), addDayKey(to, 2)) as { title: string; start: string; all_day: number }[]
	).map((e) => specialEvent(e.all_day ? e.start : dayOf(e.start), e.title));
	return specialDaysBetween(from, to, (year) => [
		...birthdays(people, year),
		...events.filter((d) => d.day.startsWith(`${year}-`)),
	]);
}

/**
 * The reminders that come due around `today` (YYYY-MM-DD), each with the day it's for (and an event's
 * title and start), the day it reminds on, and for hours before an event, when. The caller checks each
 * phone's own clock, so a day either side is included.
 */
export function specialRemindersAround(db: DB, today: string, dayOf: (start: string) => string) {
	const rows = db.prepare('SELECT * FROM special_reminders').all() as Row[];
	if (!rows.length) return [];
	// Up to two weeks ahead, for the two-weeks-before ones.
	const from = addDayKey(today, -1);
	// Up to a year ahead, for the months-before ones.
	const to = addDayKey(today, 370);
	const days = specialDaysOn(db, from, to, dayOf);
	const series = db.prepare(
		`SELECT title, start, all_day FROM events
    WHERE 'series:' || calendar_id || ':' || COALESCE(series_id, id) = ? AND sync_state != 'pending_delete'
    AND start >= ? AND start < ?
    ORDER BY start`,
	);
	return rows.flatMap((r) => {
		const date = dateOfKey(r.key);
		const on: { day: string; picture: string; name: string; start?: string; allDay?: boolean }[] = date
			? [{ day: date, picture: '📅', name: r.name }]
			: r.key.startsWith('series:')
				? (series.all(r.key, from, addDayKey(to, 1)) as { title: string; start: string; all_day: number }[]).map(
						(e) => ({
							day: e.all_day ? e.start : dayOf(e.start),
							picture: '📅',
							name: e.title,
							start: e.start,
							allDay: !!e.all_day,
						}),
					)
				: days.filter((d) => d.key === r.key).map((d) => ({ ...d, name: r.name }));
		const before = beforeOf(r);
		const hours = before?.unit === 'hour' ? before.amount : 0;
		return on
			.filter((d) => !hours || (d.start && !d.allDay))
			.map((d) => {
				const at = hours && d.start ? Date.parse(d.start) - hours * 3_600_000 : null;
				return { ...r, ...d, before, remindOn: at ? dayOf(new Date(at).toISOString()) : remindDay(d.day, before), at };
			})
			.filter((d) => d.remindOn >= addDayKey(today, -1) && d.remindOn <= addDayKey(today, 1));
	});
}

const beforeOf = (r: Row): Before | null => (r.amount && r.unit ? { amount: r.amount, unit: r.unit } : null);
/** Roughly how long before, in hours, to put them in order. */
const HOURS: Record<Unit, number> = { hour: 1, day: 24, week: 168, month: 730 };
const length = (b: Before | null) => (b ? b.amount * HOURS[b.unit] : 0);

/** Why a reminder can't be that long before; null when it can. `timed`: hours before are fine. */
export function reminderProblem({ before }: ReminderInput, timed: boolean) {
	if (before?.unit === 'hour' && !timed) return 'Hours before are for events';
	if (before && before.amount > MOST[before.unit]) return `At most ${MOST[before.unit]} ${before.unit}s before`;
	return null;
}

/** Adds a reminder on `key` (called `name`), just for that person; answers with its id. */
export function addReminder(
	db: DB,
	memberId: string | null,
	key: string,
	name: string,
	{ before, note }: ReminderInput,
) {
	const id = randomUUID();
	db.prepare(
		'INSERT INTO special_reminders (id, member_id, key, name, amount, unit, note) VALUES (?, ?, ?, ?, ?, ?, ?)',
	).run(id, memberId, key, name, before?.amount ?? null, before?.unit ?? null, note || null);
	return id;
}

/**
 * Whether it's just the once and over: a day that's past in every time zone, or an event that doesn't
 * repeat and has started (all day: its first day's past). Special days and repeating events come round again.
 */
function isOver(db: DB, key: string, now: Date) {
	const date = dateOfKey(key);
	if (date) return overEverywhere(date, now);
	if (!key.startsWith('series:')) return false;
	const events = db
		.prepare(
			`SELECT start, all_day, remote_id FROM events WHERE 'series:' || calendar_id || ':' || COALESCE(series_id, id) = ?`,
		)
		.all(key) as { start: string; all_day: number; remote_id: string | null }[];
	return (
		events.length > 0 &&
		events.every(
			(e) =>
				// A repeat, as in events.ts.
				!e.remote_id?.includes('#') &&
				(e.all_day ? overEverywhere(e.start, now) : Date.parse(e.start) <= now.getTime()),
		)
	);
}

export function registerSpecialReminders(app: FastifyInstance, db: DB) {
	/** Whose they are: the signed-in grown-up (on your own machine with no sign-in, everyone's are one). */
	const mine = (req: FastifyRequest) => req.raw.viewer?.memberId ?? '';

	app.get('/api/special-reminders', async (req): Promise<SpecialReminder[]> =>
		(
			db
				.prepare(`SELECT * FROM special_reminders WHERE COALESCE(member_id, '') = ? ORDER BY created_at`)
				.all(mine(req)) as Row[]
		)
			.map((r) => ({ id: r.id, key: r.key, before: beforeOf(r), note: r.note }))
			// Furthest ahead first.
			.sort((a, b) => length(b.before) - length(a.before)),
	);

	app.post<{ Body: SpecialReminderNew }>(
		'/api/special-reminders',
		{ schema: { body: schemaOf(SpecialReminderNew) } },
		async (req, reply) => {
			const viewer = req.raw.viewer;
			if (viewer && viewer.role !== 'guardian') return reply.code(403).send({ error: 'Reminders are for grown-ups' });
			const { key, name, before, note } = req.body;
			const problem = reminderProblem({ before, note }, key.startsWith('series:'));
			if (problem) return reply.code(400).send({ error: problem });
			if (isOver(db, key, new Date())) return reply.code(400).send({ error: 'That day has already gone by' });
			const id = addReminder(db, viewer?.memberId ?? null, key, name, { before, note });
			reply.code(201);
			return { id };
		},
	);

	app.delete<{ Params: { id: string } }>('/api/special-reminders/:id', async (req, reply) => {
		const res = db
			.prepare(`DELETE FROM special_reminders WHERE id = ? AND COALESCE(member_id, '') = ?`)
			.run(req.params.id, mine(req));
		return res.changes ? reply.code(204).send() : reply.code(404).send({ error: 'Reminder not found' });
	});
}
