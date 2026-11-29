import { addDayKey, dayIn } from '../../shared/days.ts';
import { atLocal } from '../../shared/prepTimes.ts';
import { weekday, type Freq, type Repeat } from '../../shared/repeat.ts';
import { basic, firstDay, realZone } from './repeat.ts';

// A repeating event's rule read back from its calendar (RRULE), as the form shows it. One the form can't show
// (the second Tuesday, ten times) comes back null and is left for its own calendar to change, so it's never
// made simpler by accident.

const DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const KNOWN = ['FREQ', 'INTERVAL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'UNTIL', 'WKST'];

/** An instant as RRULE writes it (20261009T010000Z) in ms. */
export const fromBasic = (s: string) =>
	Date.parse(s.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/, '$1-$2-$3T$4:$5:$6Z'));
const dayFromBasic = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

/** The parts of a rule, "FREQ=WEEKLY;BYDAY=TU" (with or without "RRULE:"). */
const partsOf = (rule: string) =>
	new Map(
		rule
			.replace(/^RRULE:/i, '')
			.split(';')
			.filter(Boolean)
			.map((p) => {
				const [k, v = ''] = p.split('=');
				return [k.toUpperCase(), v.toUpperCase()] as const;
			}),
	);

/** The last day it can be on. UNTIL before that day's time (a repeat ended there) means the day before. */
function untilDay(until: string, e: { allDay: boolean; start: string }, timeZone: string) {
	if (e.allDay || !until.includes('T')) return dayFromBasic(until);
	const at = fromBasic(until);
	const day = dayIn(timeZone)(new Date(at).toISOString());
	const clock = (t: number) => t - atLocal(dayIn(timeZone)(new Date(t).toISOString()), 0, timeZone);
	return clock(at) < clock(Date.parse(e.start)) ? addDayKey(day, -1) : day;
}

/** A rule as the form has it, for the event whose first day is `e`; null when the form can't show it. */
export function parseRule(rule: string, e: { allDay: boolean; start: string }, timeZone: string): Repeat | null {
	if (!realZone(timeZone)) return null;
	const p = partsOf(rule);
	if ([...p.keys()].some((k) => !KNOWN.includes(k))) return null;
	const freq = (p.get('FREQ') ?? '').toLowerCase() as Freq;
	if (!['daily', 'weekly', 'monthly', 'yearly'].includes(freq)) return null;
	const every = Number(p.get('INTERVAL') ?? 1);
	if (!Number.isInteger(every) || every < 1 || every > 99) return null;
	const first = firstDay(e, timeZone);
	const byDay = p.get('BYDAY')?.split(',');
	let days: number[] | undefined;
	if (byDay) {
		if (freq !== 'weekly') return null;
		const on = byDay.map((d) => DAYS.indexOf(d)).sort();
		if (on.includes(-1) || !on.includes(weekday(first))) return null;
		// Every 2 weeks on Sunday and another day depends on which day weeks start on, which the form doesn't say.
		if (every > 1 && on.length > 1 && on.includes(0)) return null;
		if (on.length > 1) days = on;
	}
	const monthDay = p.get('BYMONTHDAY');
	if (monthDay && ((freq !== 'monthly' && freq !== 'yearly') || Number(monthDay) !== Number(first.slice(8))))
		return null;
	const month = p.get('BYMONTH');
	if (month && (freq !== 'yearly' || Number(month) !== Number(first.slice(5, 7)))) return null;
	const until = p.get('UNTIL');
	return {
		freq,
		every,
		...(days ? { days } : {}),
		...(until ? { until: untilDay(until, e, timeZone) } : {}),
		timeZone,
	};
}

/** A rule with when it ends replaced (null: never), the rest as it was. */
export function withUntil(rule: string, until: string | null) {
	const kept = rule
		.replace(/^RRULE:/i, '')
		.split(';')
		.filter((p) => p && !/^(UNTIL|COUNT)=/i.test(p));
	return [...kept, ...(until ? [`UNTIL=${until}`] : [])].join(';');
}

/** UNTIL for the last day it can be on, as the form has it. */
export const untilOf = (r: Repeat, allDay: boolean) =>
	!r.until ? null : allDay ? r.until.replaceAll('-', '') : basic(atLocal(addDayKey(r.until, 1), 0, r.timeZone) - 1000);
