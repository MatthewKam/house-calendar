import { createHash } from 'node:crypto';
import { createContext, Script } from 'node:vm';
import ICAL from 'ical.js';
import { Plain } from '../aiProblem.ts';
import { cancelled, locationOf, MAX_OCCURRENCES, notesOf } from './ical.ts';
import { knownZone, realZone, wall } from './repeat.ts';
import type { RemoteEvent } from './types.ts';

// Another app's calendar (GameChanger, a school's): one .ics file with every event in it. It comes from
// outside, so it's read more warily than iCloud's: its own time zone definitions are never used (ical.ts
// registers iCloud's for the whole server), and reading it is given only so long.

/** The most of one calendar that's kept. */
const MOST_EVENTS = 5_000;
/** Reading one takes milliseconds; a rule made to run forever is stopped here. */
const READ_MS = 2_000;

type Prop = [name: string, params: Record<string, string>, type: string, ...values: unknown[]];
type Comp = [name: string, props: Prop[], comps: Comp[]];

/** Outlook's names for zones, as school calendars often have them. */
const WINDOWS: Record<string, string> = {
	'Eastern Standard Time': 'America/New_York',
	'Central Standard Time': 'America/Chicago',
	'Mountain Standard Time': 'America/Denver',
	'US Mountain Standard Time': 'America/Phoenix',
	'Pacific Standard Time': 'America/Los_Angeles',
	'Alaskan Standard Time': 'America/Anchorage',
	'Hawaiian Standard Time': 'Pacific/Honolulu',
	'GMT Standard Time': 'Europe/London',
};

const prop = (c: Comp, name: string) => c[1].find((p) => p[0] === name);
const text = (c: Comp, name: string) => String(prop(c, name)?.[3] ?? '').trim();

const FLOATING = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(Z?)$/;
/** An instant from a clock's time in a zone ("2026-11-06T16:00:00", or with Z). */
function instant(value: string, zone: string) {
	const m = FLOATING.exec(value);
	if (!m) throw new Error('not a time');
	if (m[5]) return Date.parse(value);
	const clock = Date.parse(`${value}Z`);
	// How far the zone's clock is from UTC near then (worked out twice, for a day the clocks change).
	const first = clock - (wall(zone, clock) - clock);
	return clock - (wall(zone, first) - first);
}

/** A zone a time is given in, as the server knows it; `otherwise` when it doesn't. */
function zoneNamed(tzid: string | undefined, otherwise: string) {
	if (!tzid) return otherwise;
	const name = WINDOWS[tzid] ?? tzid;
	if (realZone(name)) return name;
	// "/freeassociation.sourceforge.net/America/New_York"
	const end = name.split('/').slice(-2).join('/');
	return realZone(end) ? end : otherwise;
}

/** A time moved onto the event's own clock, so the rule's days and the changed ones line up. */
const onClock = (value: unknown, from: string, zone: string) =>
	typeof value === 'string' && FLOATING.test(value)
		? new Date(wall(zone, instant(value, from))).toISOString().slice(0, 19)
		: value;

const TIMES = new Set(['dtstart', 'dtend', 'recurrence-id', 'exdate', 'rdate']);
const FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);

/** One event (and its changed days), every time in it on the clock of `zone`. */
function settle(c: Comp, zone: string, otherwise: string): Comp {
	const props = c[1].flatMap((p): Prop[] => {
		const [name, params, type, ...values] = p;
		if (TIMES.has(name)) {
			if (type === 'period') return [];
			const { tzid, ...rest } = params;
			return [[name, rest, type, ...values.map((v) => onClock(v, zoneNamed(tzid, otherwise), zone))]];
		}
		if (name === 'rrule') {
			const rule = values[0] as { freq?: string; until?: unknown };
			// Nothing a family does repeats by the hour or faster.
			if (!FREQS.has(String(rule.freq))) return [];
			return [[name, params, type, rule.until ? { ...rule, until: onClock(rule.until, zone, zone) } : rule]];
		}
		return [p];
	});
	return [c[0], props, []];
}

const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (t: ICAL.Time) => `${t.year}-${pad(t.month)}-${pad(t.day)}`;
const clockOf = (t: ICAL.Time) => `${dayOf(t)}T${pad(t.hour)}:${pad(t.minute)}:${pad(t.second)}`;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

function read(ics: string, from: Date, to: Date, home: string): { name: string | null; events: RemoteEvent[] } {
	const parsed = ICAL.parse(ics) as unknown[];
	// A file can hold several calendars.
	const cals = (typeof parsed[0] === 'string' ? [parsed] : parsed) as Comp[];
	if (!cals.length || cals.some((c) => c[0] !== 'vcalendar')) throw new Error('not a calendar');
	const otherwise = zoneNamed(text(cals[0], 'x-wr-timezone'), home);
	const groups = new Map<string, Comp[]>();
	for (const c of cals.flatMap((cal) => cal[2])) {
		if (c[0] !== 'vevent' || !prop(c, 'dtstart')) continue;
		const uid = text(c, 'uid') || hash(`${text(c, 'summary')}\n${String(prop(c, 'dtstart')![3])}`);
		let key = uid;
		// Some apps give several events one id: each is its own, told apart by when it starts.
		if (!prop(c, 'recurrence-id') && groups.get(uid)?.some((x) => !prop(x, 'recurrence-id')))
			key = `${uid}~${String(prop(c, 'dtstart')![3])}`;
		groups.set(key, [...(groups.get(key) ?? []), c]);
	}

	const events: RemoteEvent[] = [];
	const fromDay = from.getTime();
	let unreadable = 0;
	for (const [uid, comps] of groups) {
		if (events.length >= MOST_EVENTS) break;
		// "#" is what comes before a repeat's day (sync.ts), so the id can't have one of its own.
		const id = uid.replaceAll('%', '%25').replaceAll('#', '%23');
		const first = comps.find((c) => !prop(c, 'recurrence-id')) ?? comps[0];
		const start = prop(first, 'dtstart')!;
		// A time in UTC says nothing of where it is.
		const zone = String(start[3]).endsWith('Z') ? 'UTC' : zoneNamed(start[1].tzid, otherwise);
		const add = (remoteId: string, title: string, s: ICAL.Time, e: ICAL.Time, c: ICAL.Component) => {
			let t: Pick<RemoteEvent, 'allDay' | 'start' | 'end'>;
			if (s.isDate) {
				const last = s.clone();
				last.adjust(1, 0, 0, 0);
				t = { allDay: true, start: dayOf(s), end: dayOf(e.compare(s) > 0 ? e : last) };
			} else {
				const a = instant(clockOf(s), zone);
				const b = Math.max(a, instant(clockOf(e), zone));
				t = { allDay: false, start: new Date(a).toISOString(), end: new Date(b).toISOString() };
			}
			const [a, b] = t.allDay
				? [instant(`${t.start}T00:00:00`, home), instant(`${t.end}T00:00:00`, home)]
				: [t.start, t.end].map(Date.parse);
			if (a >= to.getTime() || !(b > fromDay || (b === a && a >= fromDay)) || events.length >= MOST_EVENTS) return;
			events.push({
				remoteId,
				etag: '',
				title: title?.trim() || '(No title)',
				...t,
				location: locationOf(c),
				notes: notesOf(c),
				timeZone: t.allDay ? null : knownZone(zone),
			});
		};
		try {
			const settled = new ICAL.Component([
				'vcalendar',
				[],
				comps.map((c) => settle(c, zone, otherwise)),
			] as unknown as unknown[]);
			const vevents = settled.getAllSubcomponents('vevent');
			const master = vevents.find((v) => !v.hasProperty('recurrence-id'));
			if (!master) {
				for (const v of vevents) {
					if (cancelled(v)) continue;
					const ev = new ICAL.Event(v);
					add(`${id}#${ev.recurrenceId.toString()}`, ev.summary, ev.startDate, ev.endDate, v);
				}
				continue;
			}
			const event = new ICAL.Event(master, { exceptions: vevents.filter((v) => v !== master) });
			if (!event.isRecurring()) {
				if (!cancelled(master)) add(id, event.summary, event.startDate, event.endDate, master);
				continue;
			}
			if (cancelled(master)) continue;
			const it = event.iterator();
			// A day's margin: these are the event's own clock, not yet an instant.
			const end = to.getTime() + 86_400_000;
			for (let n = 0, next = it.next(); next && n < MAX_OCCURRENCES; n++, next = it.next()) {
				if (Date.UTC(next.year, next.month - 1, next.day) >= end) break;
				const occ = event.getOccurrenceDetails(next);
				if (cancelled(occ.item.component)) continue;
				add(`${id}#${occ.recurrenceId.toString()}`, occ.item.summary, occ.startDate, occ.endDate, occ.item.component);
			}
		} catch {
			unreadable++;
		}
	}
	// One odd event is left out; when they all are, it isn't a calendar Sprig understands.
	if (unreadable && unreadable === groups.size) throw new Error('nothing readable');
	return { name: text(cals[0], 'x-wr-calname').slice(0, 100) || null, events };
}

const run = new Script('read()');

/**
 * The events in [from, to), and the calendar's own name. `home` is the family's time zone, for times that
 * don't say theirs. Throws a Plain error (nothing of the file in it) when it isn't a calendar.
 */
export function readFeed(ics: string, from: Date, to: Date, home: string) {
	if (!/^\uFEFF?\s*BEGIN:VCALENDAR/i.test(ics)) throw new Plain("That link isn't a calendar");
	try {
		// (vm only for its time limit, which stops whatever it's running.)
		return run.runInContext(createContext({ read: () => read(ics.replace(/^\uFEFF?\s*/, ''), from, to, home) }), {
			timeout: READ_MS,
		}) as ReturnType<typeof read>;
	} catch (err) {
		throw new Plain(
			(err as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT'
				? 'That calendar is too complicated to read'
				: "Sprig couldn't read that calendar",
		);
	}
}
