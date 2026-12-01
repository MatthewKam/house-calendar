import type { DB } from './db.ts';
import type { RemoteEvent } from './providers/types.ts';
import type { Details } from './providers/icalEdit.ts';
import {
	changedThere,
	eventId,
	isSeries,
	madeWhileChanged,
	markConflict,
	NEW_ON_PHONE,
	overlayOutbox,
	same,
	seriesClash,
	type OutboxRow,
} from './outbox.ts';
import { copySeries, moveSeries } from './handover.ts';
import { isFuture, ruleChangedThere } from './phoneRules.ts';
import { applyPeople } from './people.ts';
import type { PhoneEdit, PhoneEditResults } from '../shared/calendars.ts';

// Edits made in Sprig to a phone's calendars (phoneCalendars.ts). Only the phone can save them, with
// EventKit, so they wait in the outbox (outbox.ts) like iCloud's and Google's until it sends its calendars.
// Then each is checked against what it sent, as pushOutbox checks iCloud's: changed there too, it's a
// conflict for the wall to settle; otherwise it's handed back for the phone to save, and the phone says
// how that went (takePhoneResults).

type Row = OutboxRow & { calendar_remote: string };

/** The rows waiting for this phone whose Undo has passed, in its calendars that it can save to. */
const waiting = (db: DB, source: string, now: Date) =>
	db
		.prepare(
			`SELECT o.*, c.remote_id AS calendar_remote FROM event_outbox o JOIN calendars c ON c.id = o.calendar_id
    WHERE c.source = ? AND c.writable = 1 AND o.state = 'pending' AND o.send_after <= ? ORDER BY o.id`,
		)
		.all(source, now.toISOString()) as Row[];

const detailsOf = (e: RemoteEvent): Details => ({
	title: e.title,
	allDay: e.allDay,
	start: e.start,
	end: e.end,
	location: e.location ?? null,
	notes: e.notes ?? null,
	timeZone: e.timeZone ?? null,
});

/**
 * After a phone sent its calendars (`events`, as stored): the edits for it to save now. Ones changed on the
 * phone too become conflicts; ones it already has (saved before, but the result never came) are done.
 */
export function editsForPhone(db: DB, phone: string, events: RemoteEvent[], now = new Date()): PhoneEdit[] {
	const rows = waiting(db, `phone:${phone}`, now);
	if (rows.length === 0) return [];
	const byId = new Map(events.map((e) => [e.remoteId, e]));
	const bySeries = new Map<string, RemoteEvent>();
	for (const e of events) {
		const s = e.remoteId.split('#')[0];
		if (!bySeries.has(s)) bySeries.set(s, e);
	}
	const done = db.prepare('DELETE FROM event_outbox WHERE id = ?');
	const out: PhoneEdit[] = [];
	const hand = (r: Row) =>
		out.push({
			id: r.id,
			op: r.op,
			// The phone's own calendar id, without the "<phone>:" Sprig puts in front.
			calendarId: r.calendar_remote.slice(phone.length + 1),
			eventId: r.op === 'create' ? null : r.remote_id,
			series: isSeries(r),
			changes: (({ series: _s, ...rest }) => rest)(JSON.parse(r.changes) as Record<string, unknown>),
			version: r.changes,
		});
	db.transaction(() => {
		for (const r of rows) {
			// A day of a new repeating event the phone hasn't made yet: after it has.
			if (r.remote_id.startsWith(NEW_ON_PHONE) && r.remote_id.includes('#')) continue;
			if (r.op === 'create') {
				hand(r);
				continue;
			}
			if (isSeries(r)) {
				const e = bySeries.get(r.remote_id);
				const theirs = e ? { title: e.title, location: e.location ?? null } : null;
				if (r.op === 'delete') {
					if (theirs) hand(r);
					else done.run(r.id);
				} else if (seriesClash(r, theirs)) markConflict(db, r.id, theirs);
				else hand(r);
				continue;
			}
			const e = byId.get(r.remote_id);
			const theirs = e ? detailsOf(e) : null;
			if (r.op === 'delete') {
				// Already gone on the phone: nothing to do.
				if (theirs) hand(r);
				else done.run(r.id);
				continue;
			}
			const changes = JSON.parse(r.changes) as Partial<Details>;
			// Only its time zone changed (same() passes those over): it has it if it says so.
			const was = JSON.parse(r.before) as Details | null;
			const moved =
				changes.start !== undefined &&
				(!was || was.start !== changes.start || was.end !== changes.end || was.allDay !== changes.allDay);
			const has =
				theirs &&
				(!changes.timeZone || moved || theirs.timeZone === changes.timeZone) &&
				(Object.keys(changes) as (keyof Details)[]).every((k) => same(k, theirs, changes as Details));
			if (has) done.run(r.id);
			else if (changedThere(r, theirs) || (isFuture(r) && ruleChangedThere(db, r))) markConflict(db, r.id, theirs);
			else hand(r);
		}
		overlayOutbox(db);
	})();
	return out;
}

/** What the phone did with the edits it was handed. Returns how many it saved. */
export function takePhoneResults(db: DB, phone: string, results: PhoneEditResults['results']) {
	const get = db.prepare(
		`SELECT o.*, c.remote_id AS calendar_remote FROM event_outbox o JOIN calendars c ON c.id = o.calendar_id
    WHERE o.id = ? AND c.source = ?`,
	);
	let saved = 0;
	db.transaction(() => {
		for (const res of results) {
			const r = get.get(res.id, `phone:${phone}`) as Row | undefined;
			if (!r) continue;
			if (!res.saved && isFuture(r) && r.attempts >= 2) {
				// Nothing else about it can be changed while this waits, so it isn't tried for ever: the event goes back
				// to how the phone has it, which it sends next.
				db.prepare('DELETE FROM event_outbox WHERE id = ?').run(r.id);
				continue;
			}
			if (!res.saved) {
				db.prepare('UPDATE event_outbox SET attempts = attempts + 1, error = ? WHERE id = ?').run(
					res.error || "The phone couldn't save it",
					r.id,
				);
				continue;
			}
			if (isFuture(r)) {
				// What Sprig keeps about it is for both: the days before, and from this one on if they're another event now.
				const [was, now] = [r.remote_id.split('#')[0], res.eventId?.split('#')[0]];
				if (now && now !== was) {
					copySeries(db, r.calendar_id, was, now);
					// Shown under its id till the phone sends it.
					db.prepare(
						`UPDATE events SET series_id = ? WHERE calendar_id = ? AND series_id = ?
               AND start >= (SELECT start FROM events WHERE calendar_id = ? AND remote_id = ?)`,
					).run(now, r.calendar_id, was, r.calendar_id, r.remote_id);
				}
				db.prepare('DELETE FROM event_outbox WHERE id = ?').run(r.id);
				saved++;
				continue;
			}
			let sent: Record<string, unknown>;
			try {
				sent = JSON.parse(res.version) as Record<string, unknown>;
			} catch {
				continue;
			}
			const isNew = r.remote_id.startsWith(NEW_ON_PHONE);
			// A new event can't be found again without the id the phone gave it.
			if (isNew && !res.eventId) continue;
			saved++;
			const unchanged = res.version === r.changes;
			if (isNew && r.op !== 'delete') {
				madeOnPhone(db, r, res.eventId!);
				// Changed again while the phone was saving it: that change is now an edit to the saved event (a repeating
				// one's, to every day of it).
				if (unchanged) db.prepare('DELETE FROM event_outbox WHERE id = ?').run(r.id);
				else if (sent.repeat) madeWhileChanged(db, r, sent as unknown as Details, res.eventId!.split('#')[0]);
				else
					db.prepare(`UPDATE event_outbox SET op = 'update', remote_id = ?, before = ? WHERE id = ?`).run(
						res.eventId,
						res.version,
						r.id,
					);
				continue;
			}
			if (isNew) {
				// Created, then deleted (Undo) while on its way: delete the one the phone just made (every day of it).
				madeOnPhone(db, r, res.eventId!);
				if (sent.repeat) {
					db.prepare(`UPDATE event_outbox SET remote_id = ?, before = ?, changes = ?, send_after = ? WHERE id = ?`).run(
						res.eventId!.split('#')[0],
						JSON.stringify({ title: sent.title, location: sent.location ?? null }),
						JSON.stringify({ series: true }),
						new Date().toISOString(),
						r.id,
					);
					continue;
				}
				db.prepare(`UPDATE event_outbox SET remote_id = ?, before = ?, send_after = ? WHERE id = ?`).run(
					res.eventId,
					res.version,
					new Date().toISOString(),
					r.id,
				);
				continue;
			}
			if (unchanged) {
				db.prepare('DELETE FROM event_outbox WHERE id = ?').run(r.id);
				continue;
			}
			// Changed again meanwhile: what the phone saved is the new starting point, and the rest waits.
			if (r.op === 'delete') continue;
			const before = JSON.parse(r.before) as Record<string, unknown>;
			const changes = JSON.parse(r.changes) as Record<string, unknown>;
			const { series: _s, shiftMs: shifted, durationMs: _d, ...kept } = sent;
			// Moves add up (queueSeries): only the part the phone hasn't made is left.
			if (typeof shifted === 'number') {
				const left = ((changes.shiftMs as number | undefined) ?? 0) - shifted;
				if (left) changes.shiftMs = left;
				else delete changes.shiftMs;
			}
			db.prepare('UPDATE event_outbox SET changes = ?, before = ? WHERE id = ?').run(
				JSON.stringify(changes),
				JSON.stringify({ ...before, ...kept }),
				r.id,
			);
		}
		overlayOutbox(db);
		applyPeople(db);
	})();
	return saved;
}

/** A new event is on the phone under the id it gave it: what Sprig keeps about it moves to that id. */
function madeOnPhone(db: DB, r: Row, phoneEventId: string) {
	const series = phoneEventId.split('#')[0];
	moveSeries(db, r.calendar_id, r.calendar_id, [[r.remote_id, series]]);
	// A repeating one's days, and changes waiting for any of them: the same days under the phone's id.
	const days = db
		.prepare(`SELECT id, remote_id FROM events WHERE calendar_id = ? AND series_id = ? AND remote_id LIKE '%#%'`)
		.all(r.calendar_id, r.remote_id) as { id: string; remote_id: string }[];
	for (const d of days) {
		const remoteId = `${series}${d.remote_id.slice(r.remote_id.length)}`;
		db.prepare('DELETE FROM event_members WHERE event_id = ?').run(d.id);
		db.prepare(
			`UPDATE OR IGNORE events SET id = ?, remote_id = ?, series_id = ?,
         sync_state = CASE sync_state WHEN 'pending_create' THEN 'synced' ELSE sync_state END WHERE id = ?`,
		).run(eventId(r.calendar_id, remoteId), remoteId, series, d.id);
		db.prepare('DELETE FROM events WHERE id = ?').run(d.id);
	}
	db.prepare(
		`UPDATE event_outbox SET remote_id = ? || substr(remote_id, ?) WHERE calendar_id = ? AND substr(remote_id, 1, ?) = ?`,
	).run(series, r.remote_id.length + 1, r.calendar_id, r.remote_id.length + 1, `${r.remote_id}#`);
	const old = eventId(r.calendar_id, r.remote_id);
	db.prepare('DELETE FROM event_members WHERE event_id = ?').run(old);
	db.prepare(
		`UPDATE OR IGNORE events SET id = ?, remote_id = ?, series_id = ?, sync_state = 'synced' WHERE id = ?`,
	).run(eventId(r.calendar_id, phoneEventId), phoneEventId, series, old);
	// Already there under its new id (the phone sent it meanwhile): the stand-in goes.
	db.prepare('DELETE FROM events WHERE id = ?').run(old);
}
