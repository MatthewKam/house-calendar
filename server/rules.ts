import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import { copySeries, moveSeries } from './handover.ts';
import { eventId, newDays } from './outbox.ts';
import { applyPeople } from './people.ts';
import type { Details } from './providers/icalEdit.ts';
import { repeatProblem } from './providers/repeat.ts';
import type { EventStore } from './providers/types.ts';
import type { EventRule } from '../shared/events.ts';
import type { Repeat } from '../shared/repeat.ts';

// Changing how an iCloud or Google event repeats, from one day of it on. Unlike other edits (outbox.ts) it's
// made there and then, while the person waits: the event is read as it is now, the new one (this day and
// after) is made, and the old one is ended before it, only if it's still as it was read. If that can't be
// done, the new one is taken back, so either all of it happened or none did.

export class RuleError extends Error {
	constructor(
		message: string,
		readonly status = 409,
	) {
		super(message);
	}
}

const GONE = "It isn't in its calendar any more";
const MEANWHILE = 'It was changed in its calendar just now. Try again.';

interface Row {
	id: string;
	calendar_id: string;
	remote_id: string | null;
	series_id: string | null;
	start: string;
	all_day: number;
}
interface Calendar {
	id: string;
	remote_id: string;
	provider: string;
}

/** Anything the service can't do or be reached for, in words for the person. */
async function reach<T>(work: Promise<T>): Promise<T> {
	try {
		return await work;
	} catch (err) {
		if (err instanceof RuleError) throw err;
		throw new RuleError(`The calendar couldn't be reached, so nothing changed. ${(err as Error).message}`, 503);
	}
}

const waiting = (db: DB, row: Row) =>
	!!db
		.prepare(
			`SELECT 1 FROM event_outbox WHERE calendar_id = @c AND (remote_id = @s OR substr(remote_id, 1, length(@s) + 1) = @s || '#')`,
		)
		.get({ c: row.calendar_id, s: row.series_id ?? row.remote_id });

/** How an event repeats in its calendar now, or why that can't be changed here. */
export async function readEventRule(db: DB, store: EventStore, cal: Calendar, row: Row): Promise<EventRule> {
	if (waiting(db, row)) return { repeat: null, why: 'Its last change is still being saved. Try again in a moment.' };
	const there = await reach(store.readRule(cal.remote_id, row.remote_id!.split('#')[0]));
	if (!there) throw new RuleError(GONE, 404);
	return { repeat: there.repeat, why: there.why };
}

const same = (a: Repeat, b: Repeat) =>
	a.freq === b.freq && a.every === b.every && JSON.stringify(a.days ?? null) === JSON.stringify(b.days ?? null);

/**
 * Changes how the event `row` is a day of repeats, from that day on; null: it stops after it. `details`: the
 * day with whatever else was changed on it, and `changed` whether anything was. Answers with the id of the day
 * now; `rest`: the other changes are still to be made to that one day (it only stopped).
 */
export async function changeEventRule(
	db: DB,
	store: EventStore,
	cal: Calendar,
	row: Row,
	details: Details,
	changed: boolean,
	rule: Repeat | null,
): Promise<{ id: string; rest: boolean }> {
	const remoteId = row.remote_id!;
	const series = remoteId.split('#')[0];
	if (waiting(db, row)) throw new RuleError('Its last change is still being saved. Try again in a moment.');
	const there = await reach(store.readRule(cal.remote_id, series));
	if (!there) throw new RuleError(GONE);
	if (there.why) throw new RuleError(there.why);
	const { repeat: was, version } = there;

	// An ordinary event starts repeating: the same event, with a rule.
	if (!was) {
		if (!rule || remoteId.includes('#')) throw new RuleError(MEANWHILE);
		const problem = repeatProblem(rule, details);
		if (problem) throw new RuleError(problem, 400);
		const next = { ...details, repeat: rule };
		if (!(await reach(store.addRule(cal.remote_id, series, version, next)))) throw new RuleError(MEANWHILE);
		return { id: show(db, cal, row, series, next, 'all'), rest: false };
	}
	if (!remoteId.includes('#')) throw new RuleError(MEANWHILE);

	if (!rule) {
		if (!(await reach(store.endSeries(cal.remote_id, remoteId, version, true)))) throw new RuleError(MEANWHILE);
		hideFrom(db, row, false);
		return { id: row.id, rest: changed };
	}
	// It keeps its own clock, unless it has none to speak of.
	const repeat: Repeat = { ...rule, timeZone: was.timeZone === 'UTC' ? rule.timeZone : was.timeZone };
	const problem = repeatProblem(repeat, details);
	if (problem) throw new RuleError(problem, 400);
	// Only when it stops: nothing to split.
	if (!changed && same(was, repeat)) {
		if (!(await reach(store.setUntil(cal.remote_id, series, version, { ...was, until: repeat.until }))))
			throw new RuleError(MEANWHILE);
		if (repeat.until) hideAfter(db, row, repeat.until);
		return { id: row.id, rest: false };
	}
	const next = { ...details, repeat };
	const made =
		cal.provider === 'google'
			? randomUUID().replaceAll('-', '')
			: new URL(`${randomUUID().toUpperCase()}.ics`, series).href;
	const takeBack = async () => {
		const mine = await store.readSeries(cal.remote_id, made);
		if (mine) await store.removeSeries(cal.remote_id, made, mine.version);
	};
	try {
		// Its alarms, color and the like come along (everything but when it is and what's changed).
		await store.createLike(cal.remote_id, made, version, next);
	} catch (err) {
		// It may have got there with only the answer lost. The old one hasn't been touched.
		await takeBack().catch(() => {});
		throw new RuleError(`The calendar couldn't be reached, so nothing was changed. ${(err as Error).message}`, 503);
	}
	let ended: 'all' | 'part' | false;
	try {
		ended = await store.endSeries(cal.remote_id, remoteId, version, false);
	} catch (err) {
		// Ended, with only the answer lost? Only what's there now says. If that can't be asked either, both stay:
		// days that show twice can be put right, and days lost can't.
		const still = await store.readRule(cal.remote_id, series).catch(() => undefined);
		if (still === undefined)
			throw new RuleError(
				'The calendar stopped answering partway, so it may show twice from this day on. If it does, delete one of them there.',
				503,
			);
		const asItWas = still !== null && JSON.stringify(still.repeat) === JSON.stringify(was);
		if (asItWas) {
			await takeBack().catch(() => {});
			throw new RuleError(`The calendar couldn't be reached, so nothing was changed. ${(err as Error).message}`, 503);
		}
		ended = still === null ? 'all' : 'part';
	}
	if (!ended) {
		await takeBack().catch(() => {});
		throw new RuleError(MEANWHILE);
	}
	return { id: show(db, cal, row, made, next, ended), rest: false };
}

/** The old event's days from this one on go (after: those after it only). */
function hideFrom(db: DB, row: Row, andThis: boolean) {
	db.prepare(`DELETE FROM events WHERE calendar_id = ? AND series_id = ? AND (start > ? OR (? AND id = ?))`).run(
		row.calendar_id,
		row.series_id,
		row.start,
		andThis ? 1 : 0,
		row.id,
	);
}
function hideAfter(db: DB, row: Row, until: string) {
	// By the day at UTC, a day's grace: the sync that follows settles the last one.
	const past = new Date(Date.parse(until) + 2 * 86_400_000).toISOString().slice(0, 10);
	db.prepare('DELETE FROM events WHERE calendar_id = ? AND series_id = ? AND start >= ?').run(
		row.calendar_id,
		row.series_id,
		past,
	);
}

/**
 * Shows it changed at once, under the ids the sync that follows will give its days, and takes what Sprig keeps
 * about it along: moved, when none of the old one is left, or else a copy for each.
 */
function show(db: DB, cal: Calendar, row: Row, series: string, d: Details, ended: 'all' | 'part'): string {
	const days = newDays(series, d, cal.provider);
	db.transaction(() => {
		const old = row.series_id ?? row.id;
		if (old !== series) {
			if (ended === 'all') moveSeries(db, cal.id, cal.id, [[old, series]]);
			else copySeries(db, cal.id, old, series);
		}
		if (ended === 'all')
			db.prepare('DELETE FROM events WHERE calendar_id = ? AND (series_id = ? OR id = ?)').run(cal.id, old, row.id);
		else hideFrom(db, row, true);
		const insert = db.prepare(
			`INSERT OR IGNORE INTO events (id, calendar_id, title, all_day, start, end, location, notes, remote_id, series_id, sync_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'synced')`,
		);
		for (const x of days)
			insert.run(
				eventId(cal.id, x.remoteId),
				cal.id,
				d.title,
				x.allDay ? 1 : 0,
				x.start,
				x.end,
				d.location ?? null,
				d.notes ?? null,
				x.remoteId,
				series,
			);
		applyPeople(db, cal.id);
	})();
	return eventId(cal.id, days[0].remoteId);
}
