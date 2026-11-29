import ICAL from 'ical.js';
import type { Repeat } from '../../shared/repeat.ts';
import { newEvent, type Details } from './icalEdit.ts';
import { basic } from './repeat.ts';
import { parseRule, untilOf, withUntil } from './rule.ts';

// How a CalDAV resource repeats, read and changed (rules.ts). Its days changed on their own are separate
// components (with a RECURRENCE-ID); ones past where it's made to end go with the days they were.

type Repeating = Details & { repeat: Repeat };

function load(ics: string) {
	const root = new ICAL.Component(ICAL.parse(ics));
	for (const tz of root.getAllSubcomponents('vtimezone')) ICAL.TimezoneService.register(tz);
	const vevents = root.getAllSubcomponents('vevent');
	return { root, vevents, master: vevents.find((v) => !v.hasProperty('recurrence-id')) };
}

function stamp(v: ICAL.Component) {
	const now = ICAL.Time.fromJSDate(new Date(), true);
	v.updatePropertyWithValue('dtstamp', now);
	v.updatePropertyWithValue('last-modified', now);
	v.updatePropertyWithValue('sequence', Number(v.getFirstPropertyValue('sequence') ?? 0) + 1);
}

const startOf = (v: ICAL.Component) => v.getFirstPropertyValue('dtstart') as ICAL.Time;
const day = (t: ICAL.Time) => t.toString().slice(0, 10);

/** Which zone an event's times are in, by name; UTC when it names none. */
const zoneOf = (v: ICAL.Component) =>
	(v.getFirstProperty('dtstart')!.getParameter('tzid') as string | undefined) ?? 'UTC';

export function readRule(ics: string): { repeat: Repeat | null; why: string | null } {
	const { vevents, master } = load(ics);
	const no = (why: string) => ({ repeat: null, why });
	const OTHER = "How it repeats can't be changed here. Change it in its own calendar.";
	if (!master || !startOf(master)) return no(OTHER);
	if (vevents.some((v) => v.hasProperty('attendee')))
		return no("It has guests, so how it repeats can't be changed here. Change it in its own calendar.");
	const rules = master.getAllProperties('rrule');
	if (rules.length === 0 && !master.hasProperty('rdate')) return { repeat: null, why: null };
	if (rules.length !== 1 || master.hasProperty('rdate') || master.hasProperty('exrule')) return no(OTHER);
	const start = startOf(master);
	const e = start.isDate
		? { allDay: true, start: day(start) }
		: { allDay: false, start: start.toJSDate().toISOString() };
	const repeat = parseRule(String(rules[0].getFirstValue()), e, zoneOf(master));
	return repeat ? { repeat, why: null } : no(OTHER);
}

/** Sets when the series ends, and drops the days changed on their own past it. */
function setEnd(root: ICAL.Component, vevents: ICAL.Component[], master: ICAL.Component, until: string | null) {
	const rule = master.getFirstProperty('rrule')!;
	rule.setValue(ICAL.Recur.fromString(withUntil(String(rule.getFirstValue()), until)));
	if (until) {
		const past = (t: ICAL.Time) =>
			t.isDate ? day(t).replaceAll('-', '') > until.slice(0, 8) : basic(t.toJSDate().getTime()) > until;
		for (const v of vevents)
			if (v !== master && past(v.getFirstPropertyValue('recurrence-id') as ICAL.Time)) root.removeSubcomponent(v);
	}
	stamp(master);
	return root.toString();
}

export function setUntil(ics: string, repeat: Repeat): string {
	const { root, vevents, master } = load(ics);
	if (!master) throw new Error('This repeating event has no main event to change');
	return setEnd(root, vevents, master, untilOf(repeat, startOf(master).isDate));
}

/** The resource ended at the day `rid`: after it (`keep`) or before; null when nothing is left. */
export function endSeries(ics: string, rid: string, keep: boolean): string | null {
	const { root, vevents, master } = load(ics);
	if (!master) throw new Error('This repeating event has no main event to change');
	const start = startOf(master);
	const at = ICAL.Time.fromString(rid, undefined as never);
	at.zone = start.zone;
	if (!keep && at.compare(start) <= 0) return null;
	const last = at.clone();
	// An instant's end is a second before it; a day's, the day before.
	if (!keep) last.adjust(at.isDate ? -1 : 0, 0, 0, at.isDate ? 0 : -1);
	return setEnd(root, vevents, master, at.isDate ? day(last).replaceAll('-', '') : basic(last.toJSDate().getTime()));
}

/** An ordinary event made to repeat: the same event (its UID, alarms and the rest), on its own clock. */
export function addRule(ics: string, d: Repeating): string {
	const { root, master } = load(ics);
	if (!master) throw new Error('This event has no main part to change');
	const made = new ICAL.Component(ICAL.parse(newEvent('x', d)));
	const from = made.getFirstSubcomponent('vevent')!;
	words(master, from, d);
	for (const name of ['dtstart', 'dtend', 'duration', 'rrule']) master.removeAllProperties(name);
	for (const name of ['dtstart', 'dtend', 'rrule']) master.addProperty(clone(from.getFirstProperty(name)!));
	// Its zone's definition, unless it's there.
	const have = root.getAllSubcomponents('vtimezone').map((z) => String(z.getFirstPropertyValue('tzid')));
	for (const tz of made.getAllSubcomponents('vtimezone'))
		if (!have.includes(String(tz.getFirstPropertyValue('tzid'))))
			root.addSubcomponent(new ICAL.Component(JSON.parse(JSON.stringify(tz.toJSON()))));
	stamp(master);
	return root.toString();
}

const clone = (p: ICAL.Property) => new ICAL.Property(JSON.parse(JSON.stringify(p.toJSON())));

const oneLine = (v: ICAL.Component) =>
	String(v.getFirstPropertyValue('location') ?? '')
		.replace(/\s*\n\s*/g, ', ')
		.trim();

/** Sets the title, address and notes, each only when it's different (an address keeps its map pin). */
function words(v: ICAL.Component, from: ICAL.Component, d: Details) {
	const set = (name: string) => {
		v.removeAllProperties(name);
		if (from.hasProperty(name)) v.addProperty(clone(from.getFirstProperty(name)!));
	};
	set('summary');
	if (oneLine(v) !== (d.location ?? '')) {
		v.removeAllProperties('x-apple-structured-location');
		set('location');
	}
	set('description');
}

/** What a new event has of its own; the rest comes from the one it's like. */
const OWN = [
	...['uid', 'dtstamp', 'created', 'last-modified', 'sequence', 'recurrence-id'],
	...['dtstart', 'dtend', 'duration', 'rrule', 'rdate', 'exdate', 'exrule'],
	...['summary', 'description'],
];

/** A new event like the one in `ics` (its alarms, address's map pin and so on), with these details. */
export function eventLike(ics: string, uid: string, d: Repeating): string {
	const { master } = load(ics);
	const root = new ICAL.Component(ICAL.parse(newEvent(uid, d)));
	const ev = root.getFirstSubcomponent('vevent')!;
	if (!master) return root.toString();
	const sameplace = oneLine(master) === (d.location ?? '');
	if (sameplace) ev.removeAllProperties('location');
	for (const p of master.getAllProperties()) {
		if (OWN.includes(p.name)) continue;
		if ((p.name === 'location' || p.name === 'x-apple-structured-location') && !sameplace) continue;
		ev.addProperty(clone(p));
	}
	// Alarms before it; one at a set moment was the old days'.
	for (const a of master.getAllSubcomponents('valarm'))
		if (a.getFirstProperty('trigger')?.type === 'duration')
			ev.addSubcomponent(new ICAL.Component(JSON.parse(JSON.stringify(a.toJSON()))));
	return root.toString();
}
