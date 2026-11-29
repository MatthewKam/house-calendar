import type { DB } from './db.ts';
import { SEND_AFTER_MS, detailsOf, newDays, overlayOutbox, type OutboxRow } from './outbox.ts';
import type { Details } from './providers/icalEdit.ts';
import { repeatProblem } from './providers/repeat.ts';
import { RuleError } from './rules.ts';
import type { PhoneRule } from '../shared/calendars.ts';
import type { EventRule } from '../shared/events.ts';
import type { Repeat } from '../shared/repeat.ts';

// How a phone's event repeats, changed from one day of it on. The phone saves it in one go (EventKit, in
// PhoneCalendars.swift) so it waits in the outbox like other changes to its calendars, as an update to that day
// with `future`. Until the phone has saved it, what it will look like shows here: the later days' stand-ins are
// under the old series' id, so alerts and the rest hold, and nothing else about the event can be changed.

const WHY = {
	guests: "It has guests, so how it repeats can't be changed here. Change it on the phone.",
	day: 'This day was changed on its own. Open another day of it to change how it repeats.',
	other: "How it repeats can't be changed here. Change it on the phone.",
};
const OLD = "That phone's Sprig needs updating to change how its events repeat.";
export const PHONE_WAITING = 'Its last change is still waiting for the phone. Open Sprig there.';

interface Row {
	id: string;
	calendar_id: string;
	remote_id: string | null;
	series_id: string | null;
	title: string;
	all_day: number;
	start: string;
	end: string;
	location: string | null;
	notes?: string | null;
}

/** A change to how an event repeats, in an outbox row's changes. */
export interface FutureChange extends Partial<Omit<Details, 'repeat'>> {
	future: true;
	repeat: Repeat | null;
	only?: 'until';
}
export const isFuture = (r: OutboxRow) => (JSON.parse(r.changes) as { future?: boolean }).future === true;

/** The phone's rules, as it last sent them; null when its app can't change them. */
export function phoneRules(db: DB, calendarId: string): Record<string, PhoneRule> | null {
	const p = db
		.prepare(`SELECT p.rules FROM calendars c JOIN phones p ON c.source = 'phone:' || p.id WHERE c.id = ?`)
		.get(calendarId) as { rules: string | null } | undefined;
	return p?.rules ? (JSON.parse(p.rules) as Record<string, PhoneRule>) : null;
}

/** Whether how an event repeats is still to be changed on its phone. */
export const ruleWaiting = (db: DB, r: { calendar_id: string; series_id: string | null }) =>
	!!r.series_id &&
	!!db
		.prepare(
			`SELECT 1 FROM event_outbox WHERE calendar_id = ? AND substr(remote_id, 1, length(?) + 1) = ? || '#'
       AND json_extract(changes, '$.future')`,
		)
		.get(r.calendar_id, r.series_id, r.series_id);

const anyWaiting = (db: DB, r: Row) =>
	!!db
		.prepare(
			`SELECT 1 FROM event_outbox WHERE calendar_id = @c AND (remote_id = @s OR substr(remote_id, 1, length(@s) + 1) = @s || '#')`,
		)
		.get({ c: r.calendar_id, s: r.series_id });

export function readPhoneRule(db: DB, row: Row): EventRule {
	const rules = phoneRules(db, row.calendar_id);
	if (!rules) return { repeat: null, why: OLD };
	if (anyWaiting(db, row)) return { repeat: null, why: PHONE_WAITING };
	const r = rules[row.series_id!];
	return { repeat: r?.repeat ?? null, why: r?.why ? WHY[r.why] : null };
}

const same = (a: Repeat, b: Repeat) =>
	a.freq === b.freq && a.every === b.every && JSON.stringify(a.days ?? null) === JSON.stringify(b.days ?? null);

/** Saves the change for the phone, and shows it. `changes`: what else was changed on that day. */
export function queuePhoneRule(
	db: DB,
	row: Row,
	details: Details,
	changes: Partial<Details>,
	rule: Repeat | null,
	now = new Date(),
) {
	const { repeat: was, why } = readPhoneRule(db, row);
	if (why) throw new RuleError(why);
	if (!rule && !was) throw new RuleError("It doesn't repeat any more. Try again.");
	const changed = Object.keys(changes).length > 0;
	const repeat = rule && { ...rule, timeZone: was?.timeZone ?? rule.timeZone };
	if (repeat) {
		const problem = repeatProblem(repeat, details);
		if (problem) throw new RuleError(problem, 400);
	}
	const c: FutureChange = {
		...changes,
		future: true,
		repeat,
		...(repeat && was && !changed && same(was, repeat) ? { only: 'until' as const } : {}),
	};
	db.transaction(() => {
		db.prepare(
			`INSERT INTO event_outbox (calendar_id, remote_id, op, changes, before, send_after) VALUES (?, ?, 'update', ?, ?, ?)`,
		).run(
			row.calendar_id,
			row.remote_id,
			JSON.stringify(c),
			// How it repeated then, so a change made on the phone meanwhile is noticed.
			JSON.stringify({ ...detailsOf(row as never), rule: was }),
			new Date(now.getTime() + SEND_AFTER_MS).toISOString(),
		);
		overlayOutbox(db);
	})();
}

/** Whether how it repeats was changed on the phone since. */
export function ruleChangedThere(db: DB, r: OutboxRow) {
	const { rule } = JSON.parse(r.before) as { rule?: Repeat | null };
	if (rule === undefined) return false;
	const now = phoneRules(db, r.calendar_id)?.[r.remote_id.split('#')[0]];
	return !!now?.why || JSON.stringify(now?.repeat ?? null) !== JSON.stringify(rule);
}

/** The days it will have after `day` (itself left out), for what's shown until the phone has saved it. */
export function futureDays(r: OutboxRow, day: Details, c: FutureChange) {
	if (!c.repeat) return [];
	const series = r.remote_id.split('#')[0];
	return newDays(series, { ...day, repeat: c.repeat }, 'phone').slice(1);
}
