import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import { expandCalendarData } from './providers/ical.ts';
import { newEvent, type Details } from './providers/icalEdit.ts';
import { firstDay, repeatProblem } from './providers/repeat.ts';
import { addDayKey } from '../shared/days.ts';
import { atLocal } from '../shared/prepTimes.ts';
import { weekday, type Repeat } from '../shared/repeat.ts';

// Repeating events kept on this wall only. Nothing outside works out their days, so Sprig does: the rule is in
// event_repeats and each day is a row in events, as a synced calendar's are (series_id, and remote_id
// "<series>#<day>"), about a year ahead and added to as time goes on. A day changed on its own is just its row
// being different; a skipped one stays as pending_delete, so it isn't made again and Undo can bring it back.

/** How far past today (or its start) its days are made: as far as the sync keeps a synced calendar's. */
const AHEAD_DAYS = 396;
/** More days are made once there are fewer than this many ahead. */
const LOW_DAYS = 366;
/** A whole one that was deleted is kept this long, for Undo. */
const UNDO_MS = 24 * 3_600_000;
const CHECK_MS = 6 * 3_600_000;
const DAY_MS = 86_400_000;
/** Marks the days that went with the whole event (not those skipped before), in the etag a wall event has no use for. */
const WHOLE = 'whole';

type Repeating = Details & { repeat: Repeat };
interface Series {
	id: string;
	details: Repeating;
	/** The last day its days are made up to (YYYY-MM-DD). */
	made_to: string;
}
interface Row {
	id: string;
	remote_id: string | null;
	title: string;
	location: string | null;
	notes: string | null;
	all_day: number;
	start: string;
	end: string;
}
interface Day {
	day: string;
	allDay: boolean;
	start: string;
	end: string;
}
/** An event's own fields, as edited. */
type Fields = Omit<Details, 'repeat'>;

const today = () => new Date().toISOString().slice(0, 10);
const daysFrom = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY_MS);
const dayOf = (remoteId: string) => remoteId.slice(remoteId.indexOf('#') + 1);

/** One day of a repeating event kept on this wall. */
export const isWallRepeat = (r: { calendar_id: string; remote_id: string | null }) =>
	r.calendar_id === 'local' && !!r.remote_id?.includes('#');

function seriesById(db: DB, id: string): Series | undefined {
	const r = db.prepare('SELECT id, details, made_to FROM event_repeats WHERE id = ?').get(id) as
		(Omit<Series, 'details'> & { details: string }) | undefined;
	return r && { ...r, details: JSON.parse(r.details) as Repeating };
}

/** Its days up to and including `to`, by the day each starts on its own clock. */
function daysTo(d: Repeating, to: string): Map<string, Day> {
	const { timeZone } = d.repeat;
	const from = new Date(Date.parse(firstDay(d, timeZone)) - 2 * DAY_MS);
	const days = expandCalendarData(newEvent('wall', d), 'wall', '', from, new Date(Date.parse(to) + 2 * DAY_MS))
		.map((e) => ({ day: firstDay(e, timeZone), allDay: e.allDay, start: e.start, end: e.end }))
		.filter((e) => e.day <= to);
	return new Map(days.map((e) => [e.day, e]));
}

/** Whether two times are the same: instants compared as times, so "…00Z" and "….000Z" match. */
const sameTime = (allDay: boolean, a: string, b: string) => (allDay ? a === b : Date.parse(a) === Date.parse(b));
const sameTimes = (r: Row, d: Day) =>
	(r.all_day === 1) === d.allDay && sameTime(d.allDay, r.start, d.start) && sameTime(d.allDay, r.end, d.end);

/** Adds days, each for the same people as the ones there (or `memberIds`, for a new event). */
function addDays(db: DB, id: string, d: Repeating, days: Day[], memberIds: string[]) {
	const insert = db.prepare(
		`INSERT INTO events (id, calendar_id, title, all_day, start, end, location, notes, remote_id, series_id)
     VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?)`,
	);
	const member = db.prepare('INSERT OR IGNORE INTO event_members (event_id, member_id) VALUES (?, ?)');
	for (const x of days) {
		const eventId = randomUUID();
		const row = [eventId, d.title, x.allDay ? 1 : 0, x.start, x.end, d.location, d.notes ?? null];
		insert.run(...row, `${id}#${x.day}`, id);
		for (const m of memberIds) member.run(eventId, m);
	}
}

const peopleOf = (db: DB, id: string) =>
	(
		db
			.prepare(
				`SELECT DISTINCT member_id FROM event_members WHERE event_id IN (SELECT id FROM events WHERE calendar_id = 'local' AND series_id = ?)`,
			)
			.all(id) as { member_id: string }[]
	).map((r) => r.member_id);

/** How far its days are to be made: about a year from today or its start, and no less than they are (`atLeast`). */
function madeTo(d: Repeating, atLeast: string) {
	const first = firstDay(d, d.repeat.timeZone);
	const to = addDayKey(first > today() ? first : today(), AHEAD_DAYS);
	return to > atLeast ? to : atLeast;
}

/** Adds a repeating event kept on this wall; answers with its first day's id. */
export function addWallRepeat(db: DB, d: Repeating, memberIds: string[]): string {
	const id = randomUUID();
	const to = madeTo(d, '');
	const days = daysTo(d, to);
	db.prepare('INSERT INTO event_repeats (id, details, made_to) VALUES (?, ?, ?)').run(id, JSON.stringify(d), to);
	addDays(db, id, d, [...days.values()], memberIds);
	return (
		db
			.prepare(`SELECT id FROM events WHERE calendar_id = 'local' AND series_id = ? ORDER BY start LIMIT 1`)
			.get(id) as {
			id: string;
		}
	).id;
}

/** Who it's for: every day of it. */
export function setWallRepeatPeople(db: DB, id: string, memberIds: string[]) {
	const rows = db.prepare(`SELECT id FROM events WHERE calendar_id = 'local' AND series_id = ?`).all(id) as Row[];
	const clear = db.prepare('DELETE FROM event_members WHERE event_id = ?');
	const add = db.prepare('INSERT OR IGNORE INTO event_members (event_id, member_id) VALUES (?, ?)');
	for (const r of rows) {
		clear.run(r.id);
		for (const m of memberIds) add.run(r.id, m);
	}
}

/**
 * The event with the change made to `row` (one day of it) made to all of it. Its times, when they changed, are
 * worked out on its own clock, so 5:30 stays 5:30 either side of the clocks changing.
 */
function changed(d: Repeating, row: Row, next: Fields, timesChanged: boolean): { details: Repeating; by: number } {
	const details: Repeating = { ...d };
	if (next.title !== row.title) details.title = next.title;
	if ((next.location ?? null) !== (row.location ?? null)) details.location = next.location ?? null;
	if ((next.notes ?? null) !== (row.notes ?? null)) details.notes = next.notes ?? null;
	if (!timesChanged) return { details, by: 0 };
	const { timeZone } = d.repeat;
	const by = daysFrom(firstDay({ allDay: row.all_day === 1, start: row.start }, timeZone), firstDay(next, timeZone));
	const first = addDayKey(firstDay(d, timeZone), by);
	details.allDay = next.allDay;
	if (next.allDay) {
		details.start = first;
		details.end = addDayKey(first, daysFrom(next.start, next.end));
	} else {
		const clock = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', hour: 'numeric', minute: 'numeric' });
		const at = Object.fromEntries(clock.formatToParts(Date.parse(next.start)).map((p) => [p.type, Number(p.value)]));
		const start = atLocal(first, at.hour, timeZone, at.minute);
		details.start = new Date(start).toISOString();
		details.end = new Date(start + Date.parse(next.end) - Date.parse(next.start)).toISOString();
	}
	if (by)
		details.repeat = {
			...d.repeat,
			// Moved to another day: the days of the week it's on, and the last it can be, move along.
			...(d.repeat.days ? { days: d.repeat.days.map((n) => (((n + by) % 7) + 7) % 7) } : {}),
			...(d.repeat.until ? { until: addDayKey(d.repeat.until, by) } : {}),
		};
	return { details, by };
}

const UPDATE = `UPDATE events SET title = @title, location = @location, notes = @notes, all_day = @allDay,
    start = @start, end = @end, remote_id = @remoteId, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = @id`;
const timesOf = (r: Row) => ({ allDay: r.all_day, start: r.start, end: r.end });
/** A day's words once `row`'s are changed to `next`: what that changes, over its own. */
const words = (r: Row, row: Row, next: Fields) => ({
	id: r.id,
	title: next.title !== row.title ? next.title : r.title,
	location: (next.location ?? null) !== (row.location ?? null) ? (next.location ?? null) : r.location,
	notes: (next.notes ?? null) !== (row.notes ?? null) ? (next.notes ?? null) : r.notes,
});

/** A change to every day, made to one of them (`row`): what it changes is changed on them all, as the sync's is. */
export function changeWallRepeat(db: DB, row: Row & { series_id: string | null }, next: Fields) {
	const series = row.series_id ? seriesById(db, row.series_id) : undefined;
	if (!series || !row.remote_id) return;
	const as: Day = { day: dayOf(row.remote_id), allDay: next.allDay, start: next.start, end: next.end };
	const timesChanged = !sameTimes(row, as);
	const { details, by } = changed(series.details, row, next, timesChanged);
	const to = addDayKey(series.made_to, Math.max(by, 0));
	const before = daysTo(series.details, series.made_to);
	const after = daysTo(details, to);
	const rows = db
		.prepare(`SELECT * FROM events WHERE calendar_id = 'local' AND series_id = ?`)
		.all(series.id) as (Row & { remote_id: string })[];
	const people = peopleOf(db, series.id);
	const update = db.prepare(UPDATE);
	const remove = db.prepare('DELETE FROM events WHERE id = ?');
	const kept = new Set<string>();
	const [first, newFirst] = [series.details, details].map((d) => firstDay(d, d.repeat.timeZone));
	for (const r of rows) {
		// From before how it repeats was changed: not the rule's any more, so only its words change.
		if (dayOf(r.remote_id) < first && r.id !== row.id) {
			if (dayOf(r.remote_id) >= newFirst) remove.run(r.id);
			else update.run({ ...words(r, row, next), remoteId: r.remote_id, ...timesOf(r) });
			continue;
		}
		const was = before.get(dayOf(r.remote_id));
		const now = after.get(addDayKey(dayOf(r.remote_id), by));
		// Not on that day any more (the 30th moved to the 31st, in April). The one opened stays where it was put.
		if (!now && r.id !== row.id) {
			remove.run(r.id);
			continue;
		}
		const day = now?.day ?? addDayKey(dayOf(r.remote_id), by);
		kept.add(day);
		let times = { allDay: r.all_day === 1, start: r.start, end: r.end };
		if (timesChanged) {
			if (r.id === row.id) times = { allDay: next.allDay, start: next.start, end: next.end };
			else if (!was || sameTimes(r, was)) times = now!;
			// A day moved on its own moves along by as much, still apart from the rest (all day or not, it takes theirs).
			else if (r.all_day === (now!.allDay ? 1 : 0) && was.allDay === now!.allDay) {
				const move = (t: string, ms: number) =>
					now!.allDay ? addDayKey(t, Math.round(ms / DAY_MS)) : new Date(Date.parse(t) + ms).toISOString();
				const ms = Date.parse(now!.start) - Date.parse(was.start);
				times = { ...times, start: move(r.start, ms), end: move(r.end, ms) };
			} else times = now!;
		}
		update.run({
			...words(r, row, next),
			remoteId: `${series.id}#${day}`,
			allDay: times.allDay ? 1 : 0,
			start: times.start,
			end: times.end,
		});
	}
	const more = [...after.values()].filter((d) => !kept.has(d.day));
	addDays(db, series.id, details, more, people);
	db.prepare('UPDATE event_repeats SET details = ?, made_to = ? WHERE id = ?').run(
		JSON.stringify(details),
		to,
		series.id,
	);
}

/**
 * Changes how it repeats, from `row`'s day on (with what else was changed on it): the days before stay as they
 * were. Days that are still its days keep what was changed on them alone, and stay skipped if they were. null:
 * it stops after this day, or when this is the first of it, is an ordinary event again. Answers with why it can't.
 */
export function changeWallRule(
	db: DB,
	row: Row & { series_id: string | null },
	next: Fields,
	rule: Repeat | null,
): string | null {
	const series = row.series_id ? seriesById(db, row.series_id) : undefined;
	if (!series || !row.remote_id) return 'It no longer repeats';
	const key = dayOf(row.remote_id);
	const { timeZone } = series.details.repeat;
	const first = firstDay(next, timeZone);
	const rows = db
		.prepare(`SELECT * FROM events WHERE calendar_id = 'local' AND series_id = ?`)
		.all(series.id) as (Row & { remote_id: string; sync_state: string })[];
	const remove = db.prepare('DELETE FROM events WHERE id = ?');
	const update = db.prepare(UPDATE);
	const as = { title: next.title, location: next.location ?? null, notes: next.notes ?? null };
	const at = { allDay: next.allDay ? 1 : 0, start: next.start, end: next.end };
	if (!rule && !rows.some((r) => dayOf(r.remote_id) < key && r.sync_state !== 'pending_delete')) {
		for (const r of rows) if (r.id !== row.id) remove.run(r.id);
		// It keeps its series_id, which its reminders and the rest are kept by.
		update.run({ id: row.id, ...as, ...at, remoteId: null });
		db.prepare(
			`UPDATE events SET photo_id = (SELECT photo_id FROM event_flyers WHERE calendar_id = 'local' AND series_key = ?) WHERE id = ?`,
		).run(series.id, row.id);
		db.prepare(`DELETE FROM event_flyers WHERE calendar_id = 'local' AND series_key = ?`).run(series.id);
		db.prepare('DELETE FROM event_repeats WHERE id = ?').run(series.id);
		return null;
	}
	// It keeps the clock it was made on. Stopping on a day moved off its days of the week: that day's one of them.
	const old = series.details.repeat;
	const days = old.days && !old.days.includes(weekday(first)) ? [...old.days, weekday(first)] : old.days;
	const repeat: Repeat = rule ? { ...rule, timeZone } : { ...old, ...(days ? { days } : {}), until: first };
	const problem = repeatProblem(repeat, next);
	if (problem) return problem;
	const details: Repeating = { ...next, repeat };
	const to = madeTo(details, series.made_to);
	const before = daysTo(series.details, series.made_to);
	const after = daysTo(details, to);
	const people = peopleOf(db, series.id);
	const kept = new Set<string>([first]);
	update.run({ id: row.id, ...as, ...at, remoteId: `${series.id}#${first}` });
	for (const r of rows) {
		const day = dayOf(r.remote_id);
		if (r.id === row.id || (day < key && day < first)) continue;
		const now = after.get(day);
		if (!now || kept.has(day)) {
			remove.run(r.id);
			continue;
		}
		kept.add(day);
		const was = before.get(day);
		const times = !was || sameTimes(r, was) ? { ...now, allDay: now.allDay ? 1 : 0 } : timesOf(r);
		update.run({
			...words(r, row, next),
			remoteId: r.remote_id,
			allDay: times.allDay,
			start: times.start,
			end: times.end,
		});
	}
	addDays(
		db,
		series.id,
		details,
		[...after.values()].filter((d) => !kept.has(d.day)),
		people,
	);
	db.prepare('UPDATE event_repeats SET details = ?, made_to = ? WHERE id = ?').run(
		JSON.stringify(details),
		to,
		series.id,
	);
	return null;
}

/** Makes an ordinary event (already changed to `d`) repeat: it's the first day, and what's kept about it stays. */
export function makeWallRepeat(db: DB, row: { id: string; series_id: string | null }, d: Repeating) {
	const id = row.series_id ?? row.id;
	const first = firstDay(d, d.repeat.timeZone);
	const to = madeTo(d, '');
	db.prepare('INSERT INTO event_repeats (id, details, made_to) VALUES (?, ?, ?)').run(id, JSON.stringify(d), to);
	// Its flyer is kept for all its days.
	db.prepare(
		`INSERT OR REPLACE INTO event_flyers (calendar_id, series_key, photo_id)
     SELECT 'local', ?, photo_id FROM events WHERE id = ? AND photo_id IS NOT NULL`,
	).run(id, row.id);
	db.prepare('UPDATE events SET series_id = ?, remote_id = ?, photo_id = NULL WHERE id = ?').run(
		id,
		`${id}#${first}`,
		row.id,
	);
	addDays(
		db,
		id,
		d,
		[...daysTo(d, to).values()].filter((x) => x.day !== first),
		peopleOf(db, id),
	);
}

/** Deletes one day, or with `all` every day. Undo brings back what went (restoreWallRepeat). */
export function removeWallRepeat(db: DB, row: { id: string; series_id: string | null }, all: boolean) {
	if (!all) {
		db.prepare(`UPDATE events SET sync_state = 'pending_delete' WHERE id = ?`).run(row.id);
		return;
	}
	db.prepare('UPDATE event_repeats SET deleted_at = ? WHERE id = ?').run(new Date().toISOString(), row.series_id);
	db.prepare(
		`UPDATE events SET sync_state = 'pending_delete', etag = ? WHERE calendar_id = 'local' AND series_id = ? AND sync_state != 'pending_delete'`,
	).run(WHOLE, row.series_id);
}

/** Undo for that. False: it isn't deleted (or it's gone for good). */
export function restoreWallRepeat(db: DB, row: { id: string; series_id: string | null; etag?: string | null }) {
	if (row.etag === WHOLE) {
		db.prepare('UPDATE event_repeats SET deleted_at = NULL WHERE id = ?').run(row.series_id);
		db.prepare(
			`UPDATE events SET sync_state = 'synced', etag = NULL WHERE calendar_id = 'local' AND series_id = ? AND etag = ?`,
		).run(row.series_id, WHOLE);
		return true;
	}
	return (
		db.prepare(`UPDATE events SET sync_state = 'synced' WHERE id = ? AND sync_state = 'pending_delete'`).run(row.id)
			.changes > 0
	);
}

/** Takes one away for good, with everything kept about it. */
export function forgetWallRepeat(db: DB, id: string) {
	for (const t of ['event_privacy', 'event_special', 'event_flyers', 'event_checklist', 'event_packed'])
		db.prepare(`DELETE FROM ${t} WHERE calendar_id = 'local' AND series_key = ?`).run(id);
	for (const t of ['event_alerts', 'special_reminders'])
		db.prepare(`DELETE FROM ${t} WHERE key = ?`).run(`series:local:${id}`);
	db.prepare(`DELETE FROM events WHERE calendar_id = 'local' AND series_id = ?`).run(id);
	db.prepare('DELETE FROM event_repeats WHERE id = ?').run(id);
}

/** Makes the days coming up, and lets go of what was deleted long enough ago. */
export function keepWallRepeats(db: DB, now = new Date()) {
	const day = now.toISOString().slice(0, 10);
	db.transaction(() => {
		const gone = db
			.prepare('SELECT id FROM event_repeats WHERE deleted_at < ?')
			.all(new Date(now.getTime() - UNDO_MS).toISOString()) as { id: string }[];
		for (const r of gone) forgetWallRepeat(db, r.id);
		const low = db
			.prepare('SELECT id FROM event_repeats WHERE deleted_at IS NULL AND made_to < ?')
			.all(addDayKey(day, LOW_DAYS)) as { id: string }[];
		for (const r of low) {
			const s = seriesById(db, r.id)!;
			const to = addDayKey(day, AHEAD_DAYS);
			const days = [...daysTo(s.details, to).values()].filter((d) => d.day > s.made_to);
			addDays(db, s.id, s.details, days, peopleOf(db, s.id));
			db.prepare('UPDATE event_repeats SET made_to = ? WHERE id = ?').run(to, s.id);
		}
	})();
}

/** Keeps them made while the home is open. */
export function registerWallRepeats(app: FastifyInstance, db: DB) {
	keepWallRepeats(db);
	const timer = setInterval(() => keepWallRepeats(db), CHECK_MS);
	timer.unref();
	app.addHook('onClose', async () => clearInterval(timer));
}
