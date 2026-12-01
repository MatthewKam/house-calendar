import { atLocal } from '../shared/prepTimes.ts';
import { weekday } from '../shared/repeat.ts';
import { newEvent } from './providers/icalEdit.ts';
import { expandCalendarData } from './providers/ical.ts';
import { basic, firstDay } from './providers/repeat.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import type { CalendarWriter, EventStore } from './providers/types.ts';
import type { Details, SeriesChanges } from './providers/icalEdit.ts';
import { icalStore } from './providers/icalStore.ts';
import { futureDays, type FutureChange } from './phoneRules.ts';
import type { OutboxStatus } from '../shared/events.ts';

// Edits to synced events (iCloud, Google) made on the wall. Each is saved here and shown on the wall
// at once, then sent to the calendar service after the Undo window, before each sync. If it can't be
// reached the edit waits and is tried again. If the same details were changed on another device
// meanwhile, nothing is sent and the wall asks which version to keep.

/** Same remote occurrence, same local id, so React keys and an open editor survive a resync. */
export const eventId = (calendarId: string, remoteId: string) =>
	createHash('sha256').update(`${calendarId}\n${remoteId}`).digest('hex').slice(0, 32);

/** The start of a new phone event's stand-in id, until the phone has saved it under its own. */
export const NEW_ON_PHONE = 'sprig-new:';

/** Changes aren't sent until the 5-second Undo has passed (with a little to spare). */
export const SEND_AFTER_MS = 7_000;

export interface OutboxRow {
	id: number;
	calendar_id: string;
	remote_id: string;
	op: 'create' | 'update' | 'delete';
	changes: string;
	before: string;
	state: 'pending' | 'conflict';
	theirs: string | null;
	error: string | null;
	attempts: number;
	send_after: string;
}

/** The parts of a synced event row the wall can change. */
interface SyncedRow {
	id: string;
	calendar_id: string;
	remote_id: string | null;
	title: string;
	all_day: number;
	start: string;
	end: string;
	location: string | null;
	notes?: string | null;
	time_zone?: string | null;
}

export const detailsOf = (r: SyncedRow): Details => ({
	title: r.title,
	allDay: r.all_day === 1,
	start: r.start,
	end: r.end,
	location: r.location,
	notes: r.notes ?? null,
});

/** Equal as the wall shows them: instants compared as times, so "…00Z" and "….000Z" match. */
export function same(key: keyof Details, a: Details, b: Details) {
	// Calendars spell zones their own way (Asia/Calcutta, Asia/Kolkata): the instants say if it was moved.
	if (key === 'timeZone') return true;
	if ((key === 'start' || key === 'end') && !a.allDay && !b.allDay) return Date.parse(a[key]) === Date.parse(b[key]);
	return (a[key] ?? null) === (b[key] ?? null);
}

/**
 * What differs between two versions; times move together (all day, start and end, and the time zone
 * they're in when `to` says one).
 */
export function diff(from: Details, to: Details): Partial<Details> {
	const out: Partial<Details> = {};
	if (to.title !== from.title) out.title = to.title;
	const zone = to.allDay ? null : to.timeZone;
	const zoned = !!zone && zone !== from.timeZone;
	if (to.allDay !== from.allDay || !same('start', from, to) || !same('end', from, to) || zoned) {
		Object.assign(out, { allDay: to.allDay, start: to.start, end: to.end });
		if (zone) out.timeZone = zone;
	}
	if ((to.location ?? null) !== (from.location ?? null)) out.location = to.location ?? null;
	// Notes only when they're being set (a change that doesn't touch them leaves them out).
	if (to.notes !== undefined && (to.notes ?? null) !== (from.notes ?? null)) out.notes = to.notes ?? null;
	return out;
}

/** Whether the details an edit changes were changed in the calendar too since it was made (or it's gone there). */
export function changedThere(r: OutboxRow, theirs: Details | null) {
	const changes = JSON.parse(r.changes) as Partial<Details>;
	const before = JSON.parse(r.before) as Details;
	return !theirs || (Object.keys(changes) as (keyof Details)[]).some((k) => !same(k, theirs, before));
}

/** Whether a change to every day of a repeating event clashes with its title or address there now (or it's gone). */
export function seriesClash(r: OutboxRow, theirs: { title: string; location: string | null } | null) {
	const before = JSON.parse(r.before) as { title: string; location: string | null };
	const changes = JSON.parse(r.changes) as Series;
	return (
		!theirs ||
		(changes.title !== undefined && theirs.title !== before.title) ||
		(changes.location !== undefined && (theirs.location ?? null) !== (before.location ?? null))
	);
}

/** Holds an edit until someone picks which version to keep. `theirs`: how it is there now (null: gone). */
export function markConflict(db: DB, id: number, theirs: unknown) {
	db.prepare(`UPDATE event_outbox SET state = 'conflict', theirs = ?, error = NULL WHERE id = ?`).run(
		theirs ? JSON.stringify(theirs) : null,
		id,
	);
}

const find = (db: DB, calendarId: string, remoteId: string) =>
	db.prepare('SELECT * FROM event_outbox WHERE calendar_id = ? AND remote_id = ?').get(calendarId, remoteId) as
		OutboxRow | undefined;

/**
 * Adds a new event to an iCloud, Google or phone calendar: shown on the wall at once and sent straight away
 * (Undo deletes it there, also straight away). Its id is the one the sync will give it, so it stays the same event after that: iCloud's
 * is its resource's URL; Google's an id Sprig picks (letters a–v and digits, which a UUID's hex is). A phone
 * picks its own when it saves it, so until then it has a stand-in (phoneOutbox.ts swaps it).
 */
export function queueCreate(db: DB, calendar: { id: string; remote_id: string }, details: Details, now = new Date()) {
	const provider = (
		db.prepare('SELECT provider FROM calendars WHERE id = ?').get(calendar.id) as { provider: string } | undefined
	)?.provider;
	const href =
		provider === 'google'
			? randomUUID().replaceAll('-', '')
			: provider === 'phone'
				? `${NEW_ON_PHONE}${randomUUID()}`
				: new URL(`${randomUUID().toUpperCase()}.ics`, calendar.remote_id).href;
	db.transaction(() => {
		db.prepare(
			`INSERT INTO event_outbox (calendar_id, remote_id, op, changes, before, send_after) VALUES (?, ?, 'create', ?, 'null', ?)`,
		).run(calendar.id, href, JSON.stringify(details), now.toISOString());
		overlayOutbox(db);
	})();
	return eventId(calendar.id, details.repeat ? newDays(href, details, provider)[0].remoteId : href);
}

/** How far ahead a new repeating event's days show before it's sent (as far as the sync keeps them: sync.ts). */
const NEW_DAYS_MS = 396 * 86_400_000;

/** When a day of an event starts, as a phone tells it apart from the rest: 2026-10-07T00:30:00Z. */
const phoneDay = (e: { allDay: boolean; start: string }, timeZone: string) =>
	new Date(e.allDay ? atLocal(e.start, 0, timeZone) : Date.parse(e.start)).toISOString().replace(/\.\d+Z$/, 'Z');

/**
 * A new repeating event's days, under the ids the sync will give them: iCloud's its resource's URL and the
 * day's time there; Google's made from when it starts. A phone's are a stand-in's, but for the part after
 * "#" (when it starts: PhoneCalendars.swift occurrenceId), so each can be found once the phone has made it.
 */
export function newDays(href: string, d: Details, provider?: string) {
	const start = new Date(d.allDay ? `${d.start}T00:00:00` : d.start);
	const to = new Date(Math.max(Date.now(), start.getTime()) + NEW_DAYS_MS);
	return expandCalendarData(newEvent('new', d), href, '', new Date(start.getTime() - 86_400_000), to).map((e) => ({
		...e,
		remoteId:
			provider === 'google'
				? `${href}#${href}_${e.allDay ? e.start.replaceAll('-', '') : basic(Date.parse(e.start))}`
				: provider === 'phone'
					? `${href}#${phoneDay(e, d.repeat!.timeZone)}`
					: e.remoteId,
	}));
}

/** A change to every day, made to a new repeating event that hasn't been sent: its first day and its rule. */
function changeNew(d: Details, c: SeriesChanges): Details {
	const out = { ...d };
	if (c.title !== undefined) out.title = c.title;
	if (c.location !== undefined) out.location = c.location;
	if (!d.allDay) {
		const start = Date.parse(d.start) + (c.shiftMs ?? 0);
		out.start = new Date(start).toISOString();
		out.end = new Date(
			c.durationMs !== undefined ? start + c.durationMs : Date.parse(d.end) + (c.shiftMs ?? 0),
		).toISOString();
		// Moved to another day: the days of the week it's on move along.
		if (d.repeat?.days) {
			const on = (x: Details) => weekday(firstDay(x, d.repeat!.timeZone));
			const by = on(out) - on(d) + 7;
			out.repeat = { ...d.repeat, days: d.repeat.days.map((n) => (n + by) % 7) };
		}
	}
	return out;
}

/** What changed between a new repeating event as sent and as it is now, as a change to every day. */
function sentSince(sent: Details, now: Details): SeriesChanges {
	const out: SeriesChanges = {};
	if (now.title !== sent.title) out.title = now.title;
	if ((now.location ?? null) !== (sent.location ?? null)) out.location = now.location ?? null;
	const [from, to] = [Date.parse(sent.start), Date.parse(now.start)];
	if (!sent.allDay && from !== to) out.shiftMs = to - from;
	const length = Date.parse(now.end) - to;
	if (!sent.allDay && length !== Date.parse(sent.end) - from) out.durationMs = length;
	return out;
}

/**
 * Saves an edit to a synced event (changes, or a delete) and shows it on the wall right away.
 * A second edit before sending merges into the first, keeping how iCloud had it originally.
 */
export function queueEdit(
	db: DB,
	row: SyncedRow,
	op: 'update' | 'delete',
	changes: Partial<Details>,
	now = new Date(),
	/** How long Undo has; 0 sends it straight away (undoing a new event). */
	waitMs = SEND_AFTER_MS,
) {
	if (!row.remote_id) throw new Error('Not a synced event');
	const sendAfter = new Date(now.getTime() + waitMs).toISOString();
	db.transaction(() => {
		const old = find(db, row.calendar_id, row.remote_id!);
		const merged = { ...(old ? JSON.parse(old.changes) : {}), ...changes };
		if (old) {
			// Changing a new event before it's sent just changes what will be created.
			const nextOp = old.op === 'create' && op === 'update' ? 'create' : op;
			db.prepare(
				`UPDATE event_outbox SET op = ?, changes = ?, state = 'pending', theirs = NULL, error = NULL, send_after = ? WHERE id = ?`,
			).run(nextOp, JSON.stringify(merged), sendAfter, old.id);
		} else {
			// The wall's copy is iCloud's version here: edits made here always go through this table.
			db.prepare(
				`INSERT INTO event_outbox (calendar_id, remote_id, op, changes, before, send_after) VALUES (?, ?, ?, ?, ?, ?)`,
			).run(row.calendar_id, row.remote_id, op, JSON.stringify(merged), JSON.stringify(detailsOf(row)), sendAfter);
		}
		overlayOutbox(db);
	})();
}

/** Changes to every day of a repeating event are kept under the series' id (its resource URL). */
export type Series = SeriesChanges & { series: true };
export const isSeries = (r: OutboxRow) => (JSON.parse(r.changes) as { series?: boolean }).series === true;

/**
 * Saves a change to every day of a repeating event (or deleting all of it) and shows it at once.
 * `row` is any one day of it; a later change to the series merges into a waiting one.
 */
export function queueSeries(
	db: DB,
	row: SyncedRow & { series_id: string | null },
	op: 'update' | 'delete',
	changes: SeriesChanges,
	now = new Date(),
	/** How long Undo has; 0 sends it straight away (undoing a new event). */
	waitMs = SEND_AFTER_MS,
) {
	if (!row.series_id) throw new Error('Not a repeating event');
	const sendAfter = new Date(now.getTime() + waitMs).toISOString();
	db.transaction(() => {
		const old = find(db, row.calendar_id, row.series_id!);
		// New and not sent yet: the change is made to what will be created; deleted, it goes if it got there.
		if (old?.op === 'create') {
			const d = JSON.parse(old.changes) as Details;
			db.prepare('UPDATE event_outbox SET op = ?, changes = ?, error = NULL, send_after = ? WHERE id = ?').run(
				op === 'delete' ? 'delete' : 'create',
				JSON.stringify(op === 'delete' ? { ...d, series: true } : changeNew(d, changes)),
				sendAfter,
				old.id,
			);
			overlayOutbox(db);
			return;
		}
		const prev = old ? (JSON.parse(old.changes) as Series) : null;
		const merged: Series = {
			...prev,
			...changes,
			series: true,
			// Two moves add up.
			...(changes.shiftMs !== undefined && prev?.shiftMs ? { shiftMs: prev.shiftMs + changes.shiftMs } : {}),
		};
		if (old) {
			db.prepare(
				`UPDATE event_outbox SET op = ?, changes = ?, state = 'pending', theirs = NULL, error = NULL, send_after = ? WHERE id = ?`,
			).run(op, JSON.stringify(merged), sendAfter, old.id);
		} else {
			db.prepare(
				`INSERT INTO event_outbox (calendar_id, remote_id, op, changes, before, send_after) VALUES (?, ?, ?, ?, ?, ?)`,
			).run(
				row.calendar_id,
				row.series_id,
				op,
				JSON.stringify(merged),
				JSON.stringify({ title: row.title, location: row.location }),
				sendAfter,
			);
		}
		// Days already moved by an earlier waiting change move by just this one; the overlay moves the rest.
		if (op === 'update' && (changes.shiftMs || changes.durationMs !== undefined)) {
			const days = db
				.prepare(
					`SELECT id, start, end FROM events WHERE calendar_id = ? AND series_id = ? AND all_day = 0
        AND sync_state = 'pending_update'`,
				)
				.all(row.calendar_id, row.series_id) as { id: string; start: string; end: string }[];
			const move = db.prepare('UPDATE events SET start = ?, end = ? WHERE id = ?');
			for (const d of days) {
				const start = Date.parse(d.start) + (changes.shiftMs ?? 0);
				const end =
					changes.durationMs !== undefined ? start + changes.durationMs : Date.parse(d.end) + (changes.shiftMs ?? 0);
				move.run(new Date(start).toISOString(), new Date(end).toISOString(), d.id);
			}
		}
		overlayOutbox(db);
	})();
}

/** Undo for a delete made on the wall: brings the event back if the delete hasn't been sent yet. */
export function cancelDelete(db: DB, row: SyncedRow & { series_id?: string | null }): boolean {
	if (!row.remote_id) return false;
	// Deleting every day of a repeating event is kept under the series.
	const seriesDelete = row.series_id ? find(db, row.calendar_id, row.series_id) : undefined;
	if (seriesDelete && seriesDelete.op === 'delete' && isSeries(seriesDelete)) {
		db.transaction(() => {
			const { series: _s, ...rest } = JSON.parse(seriesDelete.changes) as Series;
			const created = JSON.parse(seriesDelete.before) === null;
			// A new one goes back to being created.
			if (created)
				db.prepare(`UPDATE event_outbox SET op = 'create', changes = ? WHERE id = ?`).run(
					JSON.stringify(rest),
					seriesDelete.id,
				);
			else if (Object.keys(rest).length)
				db.prepare(`UPDATE event_outbox SET op = 'update' WHERE id = ?`).run(seriesDelete.id);
			else db.prepare('DELETE FROM event_outbox WHERE id = ?').run(seriesDelete.id);
			db.prepare(
				`UPDATE events SET sync_state = 'synced' WHERE calendar_id = ? AND series_id = ? AND sync_state = 'pending_delete'`,
			).run(row.calendar_id, row.series_id);
			overlayOutbox(db);
		})();
		return true;
	}
	const old = find(db, row.calendar_id, row.remote_id);
	if (!old || old.op !== 'delete') return false;
	db.transaction(() => {
		const created = JSON.parse(old.before) === null;
		const changed = Object.keys(JSON.parse(old.changes)).length > 0;
		// A new event goes back to being created; earlier changes to an existing one still stand.
		if (created || changed)
			db.prepare(`UPDATE event_outbox SET op = ? WHERE id = ?`).run(created ? 'create' : 'update', old.id);
		else db.prepare('DELETE FROM event_outbox WHERE id = ?').run(old.id);
		db.prepare(`UPDATE events SET sync_state = ? WHERE id = ?`).run(
			created ? 'pending_create' : changed ? 'pending_update' : 'synced',
			row.id,
		);
		overlayOutbox(db);
	})();
	return true;
}

/**
 * Puts waiting edits on top of the synced copy (called after every sync replaces it, and after each
 * edit). Safe to run again: a series move only applies to days not moved yet.
 */
export function overlayOutbox(db: DB) {
	// In the order they were made: a new repeating event, then a change to one of its days.
	const rows = db
		.prepare(`SELECT o.*, c.provider FROM event_outbox o LEFT JOIN calendars c ON c.id = o.calendar_id ORDER BY o.id`)
		.all() as (OutboxRow & { provider?: string })[];
	const seriesRows = db.prepare(
		'SELECT id, start, end, all_day, sync_state FROM events WHERE calendar_id = ? AND series_id = ?',
	);
	const seriesUpdate = db.prepare(`UPDATE events SET title = COALESCE(@title, title),
      location = CASE WHEN @hasLocation THEN @location ELSE location END, start = @start, end = @end, sync_state = 'pending_update'
    WHERE id = @id`);
	const seriesRemove = db.prepare(
		`UPDATE events SET sync_state = 'pending_delete' WHERE calendar_id = ? AND series_id = ?`,
	);
	const update = db.prepare(`UPDATE events SET title = COALESCE(@title, title), all_day = COALESCE(@allDay, all_day),
      start = COALESCE(@start, start), end = COALESCE(@end, end),
      location = CASE WHEN @hasLocation THEN @location ELSE location END,
      notes = CASE WHEN @hasNotes THEN @notes ELSE notes END, time_zone = COALESCE(@timeZone, time_zone),
      sync_state = @syncState
    WHERE calendar_id = @calendarId AND remote_id = @remoteId`);
	// A new event isn't in iCloud's snapshot yet, so it's added back after each sync.
	const insert =
		db.prepare(`INSERT INTO events (id, calendar_id, title, all_day, start, end, location, notes, time_zone, remote_id, series_id, sync_state)
    VALUES (@id, @calendarId, @title, @allDay, @start, @end, @location, @notes, @timeZone, @remoteId, @seriesId, 'pending_create')
    ON CONFLICT(id) DO NOTHING`);
	const dropDays = db.prepare(`DELETE FROM events WHERE calendar_id = ? AND series_id = ?
    AND sync_state IN ('pending_create', 'pending_delete') AND remote_id NOT IN (SELECT value FROM json_each(?))`);
	const updateDay = db.prepare(`UPDATE events SET title = @title, start = @start, end = @end, location = @location,
      sync_state = 'pending_create' WHERE calendar_id = @calendarId AND remote_id = @remoteId`);
	const remove = db.prepare(`UPDATE events SET sync_state = 'pending_delete' WHERE calendar_id = ? AND remote_id = ?`);
	for (const r of rows) {
		if (isSeries(r)) {
			if (r.op === 'delete') {
				seriesRemove.run(r.calendar_id, r.remote_id);
				continue;
			}
			const c = JSON.parse(r.changes) as Series;
			for (const d of seriesRows.all(r.calendar_id, r.remote_id) as {
				id: string;
				start: string;
				end: string;
				all_day: number;
				sync_state: string;
			}[]) {
				// Fresh from iCloud (synced): move it. Already moved (pending_update): leave its times.
				const timed = !d.all_day && d.sync_state !== 'pending_update';
				const start = timed ? Date.parse(d.start) + (c.shiftMs ?? 0) : null;
				const end =
					start === null
						? d.end
						: new Date(
								c.durationMs !== undefined ? start + c.durationMs : Date.parse(d.end) + (c.shiftMs ?? 0),
							).toISOString();
				seriesUpdate.run({
					id: d.id,
					title: c.title ?? null,
					hasLocation: 'location' in c ? 1 : 0,
					location: c.location ?? null,
					start: start === null ? d.start : new Date(start).toISOString(),
					end,
				});
			}
			continue;
		}
		if (r.op === 'delete') {
			remove.run(r.calendar_id, r.remote_id);
			continue;
		}
		const c = JSON.parse(r.changes) as Partial<Details>;
		if (r.op === 'create' && c.repeat) {
			// Each of its days; ones it's no longer on go.
			const days = newDays(r.remote_id, c as Details, r.provider);
			dropDays.run(r.calendar_id, r.remote_id, JSON.stringify(days.map((d) => d.remoteId)));
			for (const d of days) {
				insert.run({
					id: eventId(r.calendar_id, d.remoteId),
					calendarId: r.calendar_id,
					remoteId: d.remoteId,
					seriesId: r.remote_id,
					title: d.title,
					allDay: d.allDay ? 1 : 0,
					start: d.start,
					end: d.end,
					location: c.location ?? null,
					notes: c.notes ?? null,
					timeZone: c.allDay ? null : (c.repeat.timeZone ?? null),
				});
				updateDay.run({
					calendarId: r.calendar_id,
					remoteId: d.remoteId,
					title: c.title,
					start: d.start,
					end: d.end,
					location: c.location ?? null,
				});
			}
			continue;
		}
		if (r.op === 'create') {
			insert.run({
				seriesId: r.remote_id,
				id: eventId(r.calendar_id, r.remote_id),
				calendarId: r.calendar_id,
				remoteId: r.remote_id,
				title: c.title,
				allDay: c.allDay ? 1 : 0,
				start: c.start,
				end: c.end,
				location: c.location ?? null,
				notes: c.notes ?? null,
				timeZone: c.allDay ? null : (c.timeZone ?? null),
			});
		}
		const f = c as unknown as FutureChange;
		if (f.future) {
			// How a phone's event repeats, from this day on: the days after it, as they'll be (phoneRules.ts).
			update.run({
				syncState: 'pending_update',
				title: f.title ?? null,
				allDay: f.allDay === undefined ? null : f.allDay ? 1 : 0,
				start: f.start ?? null,
				end: f.end ?? null,
				hasLocation: 'location' in f ? 1 : 0,
				location: f.location ?? null,
				hasNotes: 'notes' in f ? 1 : 0,
				notes: f.notes ?? null,
				timeZone: f.timeZone ?? null,
				calendarId: r.calendar_id,
				remoteId: r.remote_id,
			});
			const day = db
				.prepare('SELECT * FROM events WHERE calendar_id = ? AND remote_id = ?')
				.get(r.calendar_id, r.remote_id) as (SyncedRow & { series_id: string }) | undefined;
			if (!day) continue;
			const before = JSON.parse(r.before) as Details;
			const days = futureDays(r, detailsOf(day), f);
			const after = day.start < before.start ? day.start : before.start;
			db.prepare(
				`DELETE FROM events WHERE calendar_id = ? AND series_id = ? AND start > ? AND id != ?
           AND remote_id NOT IN (SELECT value FROM json_each(?))`,
			).run(r.calendar_id, day.series_id, after, day.id, JSON.stringify(days.map((d) => d.remoteId)));
			for (const d of days)
				insert.run({
					id: eventId(r.calendar_id, d.remoteId),
					calendarId: r.calendar_id,
					remoteId: d.remoteId,
					seriesId: day.series_id,
					title: day.title,
					allDay: d.allDay ? 1 : 0,
					start: d.start,
					end: d.end,
					location: day.location,
					notes: day.notes ?? null,
					timeZone: day.time_zone ?? null,
				});
			for (const d of days)
				updateDay.run({
					calendarId: r.calendar_id,
					remoteId: d.remoteId,
					title: day.title,
					start: d.start,
					end: d.end,
					location: day.location,
				});
			continue;
		}
		update.run({
			syncState: r.op === 'create' ? 'pending_create' : 'pending_update',
			title: c.title ?? null,
			allDay: c.allDay === undefined ? null : c.allDay ? 1 : 0,
			start: c.start ?? null,
			end: c.end ?? null,
			hasLocation: 'location' in c ? 1 : 0,
			location: c.location ?? null,
			hasNotes: 'notes' in c ? 1 : 0,
			notes: c.notes ?? null,
			timeZone: c.timeZone ?? null,
			calendarId: r.calendar_id,
			remoteId: r.remote_id,
		});
	}
}

/**
 * Sends waiting edits whose Undo window has passed, through the calendar service's EventStore (or an
 * iCloud CalendarWriter). Each is checked against the service's current version first: if the details
 * being changed were changed there too, it becomes a conflict.
 */
export async function pushOutbox(db: DB, to: EventStore | CalendarWriter, now = new Date(), source?: string) {
	const store = 'writeEvent' in to ? icalStore(to) : to;
	// With several accounts, each sends only the edits to its own calendars.
	const rows = db
		.prepare(
			`SELECT o.*, COALESCE(c.remote_id, '') AS calendar_remote FROM event_outbox o
    LEFT JOIN calendars c ON c.id = o.calendar_id
    WHERE o.state = 'pending' AND o.send_after <= ?
    AND (? IS NULL OR o.calendar_id IN (SELECT id FROM calendars WHERE source = ?)) ORDER BY o.id`,
		)
		.all(now.toISOString(), source ?? null, source ?? null) as (OutboxRow & { calendar_remote: string })[];
	const done = db.prepare('DELETE FROM event_outbox WHERE id = ?');
	// A new event is sent straight away, so it can be undone or changed while it's on its way: then the
	// row has changed and stays, as a delete (or the change) of the event that's there now.
	const created = db.prepare(`DELETE FROM event_outbox WHERE id = ? AND op = 'create' AND changes = ?`);
	const nowThere = db.prepare(`UPDATE event_outbox SET op = 'update', before = ? WHERE id = ? AND op = 'create'`);
	const result = { sent: 0, conflicts: 0, failed: 0 };
	/** New events that couldn't be made this time: changes to their days wait for them. */
	const unmade: string[] = [];
	for (const r of rows) {
		const cal = r.calendar_remote;
		if (unmade.some((href) => r.remote_id.startsWith(`${href}#`))) continue;
		try {
			// It can change there between reading and writing; then read it again (twice at most).
			let outcome: 'sent' | 'conflict' | 'retry' = 'retry';
			for (let tries = 0; tries < 2 && outcome === 'retry'; tries++) {
				if (r.op === 'create') {
					await store.create(cal, r.remote_id, JSON.parse(r.changes) as Details);
					outcome = 'sent';
					continue;
				}
				if (isSeries(r)) {
					outcome = await pushSeries(db, store, cal, r);
					continue;
				}
				const there = await store.read(cal, r.remote_id);
				const theirs = there?.details ?? null;
				if (r.op === 'delete') {
					// Already gone there: nothing to do.
					if (!there || !theirs) outcome = 'sent';
					else if (await store.remove(cal, r.remote_id, there.version)) outcome = 'sent';
					continue;
				}
				if (changedThere(r, theirs)) {
					markConflict(db, r.id, theirs);
					outcome = 'conflict';
				} else if (await store.update(cal, r.remote_id, there!.version, JSON.parse(r.changes) as Partial<Details>)) {
					outcome = 'sent';
				}
			}
			if (outcome === 'sent') {
				if (r.op !== 'create') done.run(r.id);
				else if (!created.run(r.id, r.changes).changes) {
					const sent = JSON.parse(r.changes) as Details;
					if (!sent.repeat) nowThere.run(r.changes, r.id);
					else madeWhileChanged(db, r, sent);
				}
				result.sent++;
			} else if (outcome === 'conflict') {
				result.conflicts++;
			} else {
				throw new Error('It kept changing in the calendar while saving');
			}
		} catch (err) {
			db.prepare('UPDATE event_outbox SET attempts = attempts + 1, error = ? WHERE id = ?').run(
				err instanceof Error ? err.message : String(err),
				r.id,
			);
			if (r.op === 'create') unmade.push(r.remote_id);
			result.failed++;
		}
	}
	return result;
}

/** A new repeating event got there while it was being changed here: what changed is now a change to every day. */
export function madeWhileChanged(db: DB, r: OutboxRow, sent: Details, remoteId = r.remote_id) {
	const row = db.prepare('SELECT * FROM event_outbox WHERE id = ?').get(r.id) as OutboxRow | undefined;
	// Deleted meanwhile: the delete goes next.
	if (row?.op !== 'create') return;
	const series: Series = { ...sentSince(sent, JSON.parse(row.changes) as Details), series: true };
	db.prepare(`UPDATE event_outbox SET op = 'update', changes = ?, before = ?, remote_id = ? WHERE id = ?`).run(
		JSON.stringify(series),
		JSON.stringify({ title: sent.title, location: sent.location ?? null }),
		remoteId,
		r.id,
	);
}

/** Sends a change to every day of a repeating event (or deletes it all), unless its title or address changed there too. */
async function pushSeries(
	db: DB,
	store: EventStore,
	cal: string,
	r: OutboxRow,
): Promise<'sent' | 'conflict' | 'retry'> {
	const res = await store.readSeries(cal, r.remote_id);
	if (r.op === 'delete') return !res || (await store.removeSeries(cal, r.remote_id, res.version)) ? 'sent' : 'retry';
	const theirs = res?.details ?? null;
	if (seriesClash(r, theirs)) {
		markConflict(db, r.id, theirs);
		return 'conflict';
	}
	const { series: _s, ...edit } = JSON.parse(r.changes) as Series;
	return (await store.updateSeries(cal, r.remote_id, res!.version, edit)) ? 'sent' : 'retry';
}

/**
 * Edits waiting to be sent, and conflicts waiting for a choice, for the wall's notices. `shows`
 * leaves out conflicts the viewer can't see (privacy.ts).
 */
export function outboxStatus(
	db: DB,
	shows: (calendarId: string, remoteId: string) => boolean = () => true,
): OutboxStatus {
	const rows = db.prepare('SELECT * FROM event_outbox ORDER BY id').all() as OutboxRow[];
	const pending = rows.filter((r) => r.state === 'pending');
	const phones = db
		.prepare(
			`SELECT DISTINCT p.name FROM event_outbox o JOIN calendars c ON c.id = o.calendar_id
    JOIN phones p ON c.source = 'phone:' || p.id WHERE o.state = 'pending' ORDER BY p.name`,
		)
		.all() as { name: string }[];
	return {
		pending: pending.length,
		waitingOn: phones.map((p) => p.name),
		// The newest problem sending, if edits are stuck (offline, or iCloud refusing).
		lastError: pending.filter((r) => r.error).at(-1)?.error ?? null,
		conflicts: rows
			.filter((r) => r.state === 'conflict' && shows(r.calendar_id, r.remote_id))
			.map((r) => {
				const before = JSON.parse(r.before) as Details;
				const changes = JSON.parse(r.changes) as Partial<Details>;
				return {
					id: r.id,
					// Only these are sent if the wall's version is kept; the rest stays as iCloud has it.
					changed: Object.keys(changes).filter((k) => !['repeat', 'timeZone', 'future', 'only'].includes(k)) as Exclude<
						keyof Details,
						'repeat' | 'timeZone'
					>[],
					mine: { ...before, ...changes },
					theirs: r.theirs ? (JSON.parse(r.theirs) as Details) : null,
				};
			}),
	};
}

/**
 * Settles a conflict. "mine" sends the wall's version over iCloud's (or, if it was deleted there,
 * lets it go); "theirs" drops the wall's edit and shows iCloud's version again.
 */
export function resolveConflict(db: DB, id: number, keep: 'mine' | 'theirs', now = new Date()): boolean {
	const r = db.prepare(`SELECT * FROM event_outbox WHERE id = ? AND state = 'conflict'`).get(id) as
		OutboxRow | undefined;
	if (!r) return false;
	db.transaction(() => {
		if (keep === 'mine' && r.theirs) {
			// Their version becomes the starting point, so the next send goes through.
			db.prepare(
				`UPDATE event_outbox SET state = 'pending', before = theirs, theirs = NULL, send_after = ? WHERE id = ?`,
			).run(now.toISOString(), id);
			return;
		}
		db.prepare('DELETE FROM event_outbox WHERE id = ?').run(id);
		if (isSeries(r)) {
			// Back to iCloud's title and address on every day; times come back with the next sync.
			const t = r.theirs ? (JSON.parse(r.theirs) as { title: string; location: string | null }) : null;
			if (t)
				db.prepare(
					`UPDATE events SET title = ?, location = ?, sync_state = 'synced' WHERE calendar_id = ? AND series_id = ?`,
				).run(t.title, t.location, r.calendar_id, r.remote_id);
			else db.prepare('DELETE FROM events WHERE calendar_id = ? AND series_id = ?').run(r.calendar_id, r.remote_id);
			return;
		}
		if (!r.theirs) {
			db.prepare('DELETE FROM events WHERE calendar_id = ? AND remote_id = ?').run(r.calendar_id, r.remote_id);
		} else {
			const t = JSON.parse(r.theirs) as Details;
			db.prepare(
				`UPDATE events SET title = ?, all_day = ?, start = ?, end = ?, location = ?, sync_state = 'synced'
        WHERE calendar_id = ? AND remote_id = ?`,
			).run(t.title, t.allDay ? 1 : 0, t.start, t.end, t.location, r.calendar_id, r.remote_id);
		}
	})();
	return true;
}
