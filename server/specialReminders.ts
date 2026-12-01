import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import type { Viewer } from './auth.ts';
import { accessFor, eventAccess, kidIds } from './privacy.ts';
import { Visibility } from '../shared/calendars.ts';
import { schemaOf } from './schemas.ts';
import { addDayKey, dayIn } from '../shared/days.ts';
import { atLocal } from '../shared/prepTimes.ts';
import { dateOfKey } from '../shared/dayPlans.ts';
import { birthdays, specialDaysBetween, specialEvent, type SpecialDay } from '../shared/specialDays.ts';
import {
	MOST,
	REMIND_HOUR,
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
// weeks or months before. One can be of a single thing on an event's list. push.ts sends them, at 8 in the morning on each phone's own clock (or those
// hours before), or at the time picked. One on an event can come with what's left of its pack list
// (checklists.ts), and be for another grown-up: those, unlike your own, every grown-up who sees the event
// sees, with who set it.

interface Row {
	id: string;
	member_id: string | null;
	key: string;
	name: string;
	amount: number | null;
	unit: Unit | null;
	note: string | null;
	time: string | null;
	pack: number;
	/** One thing on that list; null: all of it. */
	item_id: string | null;
	/** Who set it, when it's for someone else. */
	set_by: string | null;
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
		`SELECT id, title, start, all_day FROM events
    WHERE 'series:' || calendar_id || ':' || COALESCE(series_id, id) = ? AND sync_state != 'pending_delete'
    AND start >= ? AND start < ?
    ORDER BY start`,
	);
	return rows.flatMap((r) => {
		const date = dateOfKey(r.key);
		const on: { day: string; picture: string; name: string; start?: string; allDay?: boolean; eventId?: string }[] =
			date
				? [{ day: date, picture: '📅', name: r.name }]
				: r.key.startsWith('series:')
					? (
							series.all(r.key, from, addDayKey(to, 1)) as {
								id: string;
								title: string;
								start: string;
								all_day: number;
							}[]
						).map((e) => ({
							day: e.all_day ? e.start : dayOf(e.start),
							picture: '📅',
							name: e.title,
							start: e.start,
							allDay: !!e.all_day,
							eventId: e.id,
						}))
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
export function reminderProblem({ before, time, pack, forId, itemId }: ReminderInput, timed: boolean, event = true) {
	if (before?.unit === 'hour' && time) return 'Hours before have no time of their own';
	if (!event && (pack || forId || itemId)) return "A list, or someone else's reminder, is for events";
	if (before?.unit === 'hour' && !timed) return 'Hours before are for events';
	if (before && before.amount > MOST[before.unit]) return `At most ${MOST[before.unit]} ${before.unit}s before`;
	return null;
}

/** A grown-up, as privacy.ts asks who's looking. */
const asGuardian = (memberId: string | null) => ({ role: 'guardian', memberId }) as Viewer;

/** Whether a grown-up sees an event in full: what they can't see is never in their alerts. */
export const seesEvent = (db: DB, memberId: string | null, eventId: string) =>
	!memberId || eventAccess(db, asGuardian(memberId), eventId) === 'full';

/**
 * Why a reminder can't be set for someone else; null when it can (or it's one's own): they have to be a
 * grown-up here. `sees`: whether they see the event.
 */
export function forProblem(
	viewer: Viewer | undefined,
	forId: string | null | undefined,
	sees: (id: string) => boolean,
) {
	if (!forId || forId === viewer?.memberId) return null;
	if (!viewer?.memberId || !viewer.guardians.includes(forId)) return 'Reminders are for grown-ups';
	return sees(forId) ? null : "They can't see this event, so they can't be reminded of it";
}

/** The same for a new event, before there is one: by who it's for, and who sees it. */
export function newEventSees(db: DB, ev: { calendarId?: string; visibility?: Visibility; memberIds: string[] }) {
	const visibility =
		ev.visibility ??
		(db
			.prepare('SELECT visibility FROM calendars WHERE id = ?')
			.pluck()
			.get(ev.calendarId ?? 'local') as string | null | undefined) ??
		'everyone';
	const kids = kidIds(db);
	return (id: string) => accessFor(asGuardian(id), kids, visibility, ev.memberIds) === 'full';
}

/** What isn't ticked yet of an event's list, or of one thing on it, for this time it happens. */
export const leftToPack = (db: DB, eventId: string, itemId: string | null = null) => {
	const items = db
		.prepare(
			`SELECT c.id, c.title, EXISTS (SELECT 1 FROM event_checklist_ticks t WHERE t.item_id = c.id AND t.occurrence = e.start) AS done
      FROM events e JOIN event_checklist c ON c.calendar_id = e.calendar_id AND c.series_key = COALESCE(e.series_id, e.id)
      WHERE e.id = ? AND (? IS NULL OR c.id = ?) ORDER BY c.sort_order`,
		)
		.all(eventId, itemId, itemId) as { id: string; title: string; done: number }[];
	return { any: items.length > 0, all: items.map((x) => x.id), left: items.filter((x) => !x.done) };
};

/**
 * The events someone's to pack for now: a reminder of theirs with the pack list has come, and the event
 * hasn't started (an all-day one's first day isn't over). What's left carries over until then.
 */
function dueToPack(db: DB, memberId: string | null, timeZone: string, now: Date) {
	const rows = db
		.prepare(`SELECT * FROM special_reminders WHERE pack = 1 AND COALESCE(member_id, '') = ?`)
		.all(memberId ?? '') as Row[];
	const dayOf = dayIn(timeZone);
	const today = dayOf(now.toISOString());
	const series = db.prepare(
		`SELECT id, start, all_day FROM events
    WHERE 'series:' || calendar_id || ':' || COALESCE(series_id, id) = ? AND sync_state != 'pending_delete'
    AND calendar_id NOT IN (SELECT id FROM calendars WHERE hidden = 1)
    AND ((all_day = 0 AND start > ?) OR (all_day = 1 AND start >= ?)) AND start < ?`,
	);
	const due = new Map<string, { start: string; items: Set<string> }>();
	const next = new Map<string, number>();
	for (const r of rows) {
		const before = beforeOf(r);
		const [hour, minute] = r.time ? r.time.split(':').map(Number) : [REMIND_HOUR, 0];
		// Up to a year ahead, for the months-before ones.
		for (const e of series.all(r.key, now.toISOString(), today, addDayKey(today, 370)) as {
			id: string;
			start: string;
			all_day: number;
		}[]) {
			const hours = before?.unit === 'hour';
			if (hours && e.all_day) continue;
			const at = hours
				? Date.parse(e.start) - before.amount * 3_600_000
				: atLocal(remindDay(e.all_day ? e.start : dayOf(e.start), before), hour, timeZone, minute);
			const { all } = leftToPack(db, e.id, r.item_id);
			if (!all.length) continue;
			if (at <= now.getTime()) {
				const was = due.get(e.id) ?? { start: e.start, items: new Set<string>() };
				all.forEach((x) => was.items.add(x));
				due.set(e.id, was);
			} else next.set(e.id, Math.min(at, next.get(e.id) ?? Infinity));
		}
	}
	const tomorrow = atLocal(addDayKey(today, 1), REMIND_HOUR, timeZone);
	return [...due]
		.filter(([id]) => seesEvent(db, memberId, id))
		.sort((a, b) => a[1].start.localeCompare(b[1].start))
		.map(([id, { start, items }]) => {
			// Until the next reminder, or tomorrow morning: whichever there is before it starts.
			const allDay = start.length === 10;
			const ends = allDay ? atLocal(addDayKey(start, 1), 0, timeZone) : Date.parse(start);
			const at = next.get(id) ?? tomorrow;
			return { id, start, due: [...items], later: at < ends ? new Date(at).toISOString() : null };
		});
}

/** Those, but for the ones put away until later. */
export function toPack(db: DB, memberId: string | null, timeZone: string, now: Date) {
	const away = db
		.prepare('SELECT until FROM pack_later WHERE member_id = ? AND event_id = ? AND occurrence = ?')
		.pluck();
	return dueToPack(db, memberId, timeZone, now).filter(
		(e) => !(((away.get(memberId ?? '', e.id, e.start) as string | undefined) ?? '') > now.toISOString()),
	);
}

/** Puts one away on someone's Today until later; answers until when (null: it isn't there, or there's no later). */
export function packLater(db: DB, memberId: string | null, eventId: string, timeZone: string, now: Date) {
	const e = dueToPack(db, memberId, timeZone, now).find((x) => x.id === eventId);
	if (!e?.later) return null;
	db.prepare('INSERT OR REPLACE INTO pack_later (member_id, event_id, occurrence, until) VALUES (?, ?, ?, ?)').run(
		memberId ?? '',
		e.id,
		e.start,
		e.later,
	);
	return e.later;
}

/** Adds a reminder on `key` (called `name`), just for that person; answers with its id. */
export function addReminder(
	db: DB,
	memberId: string | null,
	key: string,
	name: string,
	{ before, note, time, pack, forId, itemId }: ReminderInput,
): string {
	// Of the whole list (an older app's): of each thing that's on it.
	if (pack && !itemId) {
		const ids = (
			db
				.prepare(
					`SELECT id FROM event_checklist WHERE 'series:' || calendar_id || ':' || series_key = ? ORDER BY sort_order`,
				)
				.pluck()
				.all(key) as string[]
		).map((item) => addReminder(db, memberId, key, name, { before, note, time, pack, forId, itemId: item }));
		if (ids.length) return ids[0];
	}
	const other = !!forId && forId !== memberId;
	const id = randomUUID();
	db.prepare(
		'INSERT INTO special_reminders (id, member_id, key, name, amount, unit, note, time, pack, set_by, item_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
	).run(
		id,
		other ? forId : memberId,
		key,
		name,
		before?.amount ?? null,
		before?.unit ?? null,
		note || null,
		time ?? null,
		pack || itemId ? 1 : 0,
		other ? memberId : null,
		itemId ?? null,
	);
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

	/** An event of a reminder's key (any repeat of it), if there is one. */
	const eventOf = (key: string) =>
		db
			.prepare(`SELECT id FROM events WHERE 'series:' || calendar_id || ':' || COALESCE(series_id, id) = ? LIMIT 1`)
			.pluck()
			.get(key) as string | undefined;
	const sees = (memberId: string, key: string) => {
		const id = eventOf(key);
		return !!id && seesEvent(db, memberId, id);
	};

	// Yours, and (a grown-up) those one grown-up set for another, on events you see.
	app.get('/api/special-reminders', async (req): Promise<SpecialReminder[]> =>
		(db.prepare('SELECT * FROM special_reminders ORDER BY created_at').all() as Row[])
			.filter((r) => {
				if ((r.member_id ?? '') === mine(req)) return true;
				const v = req.raw.viewer;
				return !!r.set_by && v?.role === 'guardian' && !!v.memberId && sees(v.memberId, r.key);
			})
			.map((r) => ({
				id: r.id,
				key: r.key,
				before: beforeOf(r),
				note: r.note,
				time: r.time,
				pack: r.pack === 1,
				itemId: r.item_id,
				memberId: r.member_id,
				setBy: r.set_by,
				mine: (r.member_id ?? '') === mine(req),
			}))
			// Furthest ahead first.
			.sort((a, b) => length(b.before) - length(a.before)),
	);

	app.post<{ Body: SpecialReminderNew }>(
		'/api/special-reminders',
		{ schema: { body: schemaOf(SpecialReminderNew) } },
		async (req, reply) => {
			const viewer = req.raw.viewer;
			if (viewer && viewer.role !== 'guardian') return reply.code(403).send({ error: 'Reminders are for grown-ups' });
			const { key, name, ...input } = req.body;
			const onEvent = key.startsWith('series:');
			const problem =
				reminderProblem(input, onEvent, onEvent) ??
				// Whoever sets it has to see the event too.
				forProblem(viewer, input.forId, (id) => sees(viewer!.memberId!, key) && sees(id, key));
			if (problem) return reply.code(400).send({ error: problem });
			if (
				input.itemId &&
				!db
					.prepare(`SELECT 1 FROM event_checklist WHERE id = ? AND 'series:' || calendar_id || ':' || series_key = ?`)
					.get(input.itemId, key)
			)
				return reply.code(400).send({ error: "It's not on the list any more" });
			if (isOver(db, key, new Date())) return reply.code(400).send({ error: 'That day has already gone by' });
			const id = addReminder(db, viewer?.memberId ?? null, key, name, input);
			reply.code(201);
			return { id };
		},
	);

	app.delete<{ Params: { id: string } }>('/api/special-reminders/:id', async (req, reply) => {
		const res = db
			// Yours, or one you set for someone.
			.prepare(`DELETE FROM special_reminders WHERE id = ? AND ? IN (COALESCE(member_id, ''), set_by)`)
			.run(req.params.id, mine(req));
		return res.changes ? reply.code(204).send() : reply.code(404).send({ error: 'Reminder not found' });
	});
}
