import ICAL from 'ical.js';
import { atLocal } from '../../shared/prepTimes.ts';
import { dayIn } from '../../shared/days.ts';
import { weekday, type Repeat } from '../../shared/repeat.ts';

// A new repeating event in the calendars' terms: its rule (RRULE, iCloud's and Google's both), and for
// iCloud the definition of its time zone (VTIMEZONE), made from the zone data this server runs with.

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const HOUR_MS = 3_600_000;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
/** An instant as RRULE and Google's ids write it: 20261009T010000Z. */
export const basic = (t: number) => new Date(t).toISOString().replace(/[-:]|\.\d+/g, '');

interface Times {
	allDay: boolean;
	start: string;
}

/** The local day an event starts. */
export const firstDay = ({ allDay, start }: Times, timeZone: string) => (allDay ? start : dayIn(timeZone)(start));

export function realZone(timeZone: string) {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone });
		return true;
	} catch {
		return false;
	}
}

/** A time zone worth keeping: a real one, and not UTC (which says nothing of where it is). */
export const knownZone = (timeZone: string | null | undefined) =>
	timeZone && !/^(Etc\/)?(UTC|GMT|UCT|Zulu|Universal)$/i.test(timeZone) && realZone(timeZone) ? timeZone : null;

/** Why an event can't repeat like that; null when it can. */
export function repeatProblem(r: Repeat, e: Times) {
	if (!realZone(r.timeZone)) return 'Unknown time zone';
	const day = firstDay(e, r.timeZone);
	if (r.days && r.freq !== 'weekly') return 'Days of the week are for weekly events';
	if (r.days && !r.days.includes(weekday(day))) return 'It has to repeat on the day it starts';
	if (r.until && (Number.isNaN(Date.parse(r.until)) || r.until < day)) return 'It stops repeating before it starts';
	return null;
}

/** Its rule: FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;UNTIL=… */
export function rrule(r: Repeat, e: Times) {
	const parts = [`FREQ=${r.freq.toUpperCase()}`];
	if (r.every > 1) parts.push(`INTERVAL=${r.every}`);
	if (r.until) {
		// The last moment of that day, on its clock (a timed event's has to be in UTC).
		const [y, m, d] = r.until.split('-').map(Number);
		const next = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
		parts.push(`UNTIL=${e.allDay ? r.until.replaceAll('-', '') : basic(atLocal(next, 0, r.timeZone) - 1000)}`);
	}
	if (r.days)
		parts.push(
			`BYDAY=${[...new Set(r.days)]
				.sort()
				.map((d) => DAYS[d])
				.join(',')}`,
		);
	// Past the 28th, the day said outright: months without it are skipped (Apple's calendars would move it to
	// their last day).
	const day = Number(firstDay(e, r.timeZone).slice(8));
	if (r.freq === 'monthly' && day > 28) parts.push(`BYMONTHDAY=${day}`);
	return parts.join(';');
}

const formats = new Map<string, Intl.DateTimeFormat>();
/** A zone's clock at an instant, as if it were UTC (ms). */
export function wall(timeZone: string, t: number) {
	let f = formats.get(timeZone);
	if (!f) {
		f = new Intl.DateTimeFormat('en-US', {
			timeZone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
		});
		formats.set(timeZone, f);
	}
	const p = Object.fromEntries(f.formatToParts(t).map((x) => [x.type, Number(x.value)]));
	return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}
const offset = (timeZone: string, t: number) => wall(timeZone, t) - t;

/** Every change of a zone's clocks in those years: when, and the offsets either side. */
function changes(timeZone: string, from: number, to: number) {
	const out: { at: number; was: number; now: number }[] = [];
	const step = 20 * 24 * HOUR_MS;
	for (let t = Date.UTC(from, 0, 1); t < Date.UTC(to + 1, 0, 1); t += step) {
		const was = offset(timeZone, t);
		const now = offset(timeZone, t + step);
		if (was === now) continue;
		let [lo, hi] = [t, t + step];
		while (hi - lo > 1000) {
			const mid = Math.floor((lo + hi) / 2000) * 1000;
			if (offset(timeZone, mid) === was) lo = mid;
			else hi = mid;
		}
		out.push({ at: hi, was, now });
	}
	return out;
}

const utcOffset = (ms: number) => {
	const min = Math.round(Math.abs(ms) / 60_000);
	return `${ms < 0 ? '-' : '+'}${pad(Math.floor(min / 60))}${pad(min % 60)}`;
};
const local = (t: number) => basic(t).slice(0, -1);

/** Years of the clocks' changes looked at: enough to know the pattern, or to list them when there's none. */
const YEARS = 30;

/** A zone's definition, from the year before `year`. */
export function vtimezone(timeZone: string, year: number): string {
	const all = changes(timeZone, year - 1, year + YEARS);
	const part = (kind: string, was: number, now: number, at: number, rule?: string) => [
		`BEGIN:${kind}`,
		`TZOFFSETFROM:${utcOffset(was)}`,
		`TZOFFSETTO:${utcOffset(now)}`,
		`DTSTART:${local(at)}`,
		...(rule ? [`RRULE:${rule}`] : []),
		`END:${kind}`,
	];
	const lines = ['BEGIN:VTIMEZONE', `TZID:${timeZone}`];
	if (!all.length) {
		const o = offset(timeZone, Date.UTC(year, 0, 1));
		lines.push(...part('STANDARD', o, o, Date.UTC(1970, 0, 1)));
	}
	// Springing forward, and falling back: each on the same Sunday of the same month every year, or listed.
	for (const kind of ['DAYLIGHT', 'STANDARD']) {
		const mine = all.filter((c) => c.now > c.was === (kind === 'DAYLIGHT'));
		if (!mine.length) continue;
		const at = mine.map((c) => new Date(c.at + c.was));
		const monthLength = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
		const same = (f: (d: Date) => unknown) => at.every((d) => f(d) === f(at[0]));
		const nth = (d: Date) => Math.ceil(d.getUTCDate() / 7);
		const last = (d: Date) => d.getUTCDate() + 7 > monthLength(d);
		const yearly =
			at.length === YEARS + 2 &&
			same((d) => d.getUTCMonth()) &&
			same((d) => d.getUTCDay()) &&
			same((d) => d.getUTCHours() * 60 + d.getUTCMinutes()) &&
			mine.every((c) => c.was === mine[0].was && c.now === mine[0].now);
		const which = yearly ? (at.every(last) ? -1 : same(nth) ? nth(at[0]) : 0) : 0;
		if (which) {
			const rule = `FREQ=YEARLY;BYMONTH=${at[0].getUTCMonth() + 1};BYDAY=${which}${DAYS[at[0].getUTCDay()]}`;
			lines.push(...part(kind, mine[0].was, mine[0].now, at[0].getTime(), rule));
		} else for (const c of mine) lines.push(...part(kind, c.was, c.now, c.at + c.was));
	}
	return [...lines, 'END:VTIMEZONE'].join('\r\n');
}

/** A zone as ical.js has it, with its definition to put in an event's resource; null for UTC. */
export function icalZone(timeZone: string, year: number) {
	if (timeZone === 'UTC' || timeZone === 'Etc/UTC') return null;
	const component = new ICAL.Component(ICAL.parse(vtimezone(timeZone, year)));
	return { component, zone: new ICAL.Timezone(component) };
}

/** An instant on a zone's clock. */
export function zonedTime(iso: string, timeZone: string, zone: ICAL.Timezone) {
	const d = new Date(wall(timeZone, Date.parse(iso)));
	return new ICAL.Time(
		{
			year: d.getUTCFullYear(),
			month: d.getUTCMonth() + 1,
			day: d.getUTCDate(),
			hour: d.getUTCHours(),
			minute: d.getUTCMinutes(),
			second: d.getUTCSeconds(),
			isDate: false,
		},
		zone,
	);
}
