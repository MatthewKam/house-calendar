import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';
import { syncOnce } from './sync.ts';
import { expandCalendarData } from './providers/ical.ts';
import { GoogleSource, type GoogleOAuth } from './providers/google.ts';
import { icalStore } from './providers/icalStore.ts';
import { addRule, endSeries, eventLike, readRule } from './providers/icalRule.ts';
import { vtimezone } from './providers/repeat.ts';
import { parseRule, withUntil } from './providers/rule.ts';
import type { CalendarSource, CalendarWriter, EventStore } from './providers/types.ts';

const zone = 'America/Los_Angeles';
const CAL = 'https://p1.icloud.com/home/';
const SOCCER = `${CAL}soccer.ics`;
const DENTIST = `${CAL}dentist.ics`;
const res = (...lines: string[]) =>
	['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', vtimezone(zone, 2026), ...lines, 'END:VCALENDAR'].join(
		'\r\n',
	);
/** Soccer: Tuesdays, 5:30 PM in Los Angeles, from Oct 6; the clocks go back on Nov 1. */
const soccer = (rule = 'FREQ=WEEKLY;UNTIL=20261111T075959Z', ...more: string[]) =>
	res(
		'BEGIN:VEVENT',
		'UID:s',
		'SUMMARY:Soccer',
		`DTSTART;TZID=${zone}:20261006T173000`,
		`DTEND;TZID=${zone}:20261006T183000`,
		`RRULE:${rule}`,
		'LOCATION:Park',
		'X-APPLE-STRUCTURED-LOCATION;VALUE=URI:geo:1,2',
		'CATEGORIES:Sport',
		'BEGIN:VALARM',
		'ACTION:DISPLAY',
		'TRIGGER:-PT30M',
		'END:VALARM',
		'END:VEVENT',
		...more,
	);
const override = (day: string, title: string) => [
	'BEGIN:VEVENT',
	'UID:s',
	`RECURRENCE-ID;TZID=${zone}:${day}T173000`,
	`SUMMARY:${title}`,
	`DTSTART;TZID=${zone}:${day}T190000`,
	`DTEND;TZID=${zone}:${day}T200000`,
	'END:VEVENT',
];
const starts = (ics: string | null) =>
	ics
		? expandCalendarData(ics, 'x', '', new Date('2026-09-01'), new Date('2027-03-01')).map((e) => e.start.slice(0, 16))
		: null;
const DAYS = ['10-07T00:30', '10-14T00:30', '10-21T00:30', '10-28T00:30', '11-04T01:30', '11-11T01:30'].map(
	(d) => `2026-${d}`,
);

describe('reading a rule', () => {
	const e = { allDay: false, start: '2026-10-07T00:30:00Z' };
	const read = (r: string) => parseRule(r, e, zone);
	it('has what the form can show', () => {
		expect(read('FREQ=DAILY;INTERVAL=3')).toEqual({ freq: 'daily', every: 3, timeZone: zone });
		expect(read('RRULE:FREQ=WEEKLY;BYDAY=TU;WKST=SU')).toEqual({ freq: 'weekly', every: 1, timeZone: zone });
		expect(read('FREQ=WEEKLY;BYDAY=TH,TU')).toMatchObject({ days: [2, 4] });
		expect(read('FREQ=MONTHLY;BYMONTHDAY=6')).toMatchObject({ freq: 'monthly' });
		expect(read('FREQ=YEARLY;BYMONTH=10;BYMONTHDAY=6')).toMatchObject({ freq: 'yearly' });
	});
	it('has the last day it is on, also for one ended just before a day', () => {
		expect(read('FREQ=WEEKLY;UNTIL=20261111T075959Z')).toMatchObject({ until: '2026-11-10' });
		expect(read('FREQ=WEEKLY;UNTIL=20261111T013000Z')).toMatchObject({ until: '2026-11-10' });
		expect(read('FREQ=WEEKLY;UNTIL=20261111T012959Z')).toMatchObject({ until: '2026-11-09' });
		expect(parseRule('FREQ=DAILY;UNTIL=20261110', { allDay: true, start: '2026-10-06' }, 'UTC')).toMatchObject({
			until: '2026-11-10',
		});
	});
	it('leaves alone what it cannot', () => {
		for (const r of [
			'FREQ=MONTHLY;BYDAY=2TU',
			'FREQ=WEEKLY;COUNT=10',
			'FREQ=MONTHLY;BYMONTHDAY=-1',
			'FREQ=MONTHLY;BYDAY=TU;BYSETPOS=1',
			'FREQ=WEEKLY;BYDAY=MO',
			'FREQ=WEEKLY;INTERVAL=2;BYDAY=SU,TU',
			'FREQ=YEARLY;BYMONTH=3',
			'FREQ=HOURLY',
			'FREQ=DAILY;INTERVAL=100',
		])
			expect([r, read(r)]).toEqual([r, null]);
		expect(parseRule('FREQ=DAILY', e, 'Customized Time Zone')).toBeNull();
	});
	it('swaps only when it ends', () => {
		expect(withUntil('RRULE:FREQ=WEEKLY;UNTIL=20260101;BYDAY=TU', '20270101')).toBe(
			'FREQ=WEEKLY;BYDAY=TU;UNTIL=20270101',
		);
		expect(withUntil('FREQ=WEEKLY;COUNT=3', null)).toBe('FREQ=WEEKLY');
	});
});

describe('a resource', () => {
	it('ends before or after one of its days, with the changed days past it gone', () => {
		const ics = soccer(undefined, ...override('20261013', 'Early'), ...override('20261103', 'Late'));
		const before = endSeries(ics, '2026-10-27T17:30:00', false)!;
		expect(starts(before)).toEqual([DAYS[0], '2026-10-14T02:00', DAYS[2]]);
		expect(before).not.toContain('Late');
		expect(starts(endSeries(ics, '2026-10-27T17:30:00', true))).toHaveLength(4);
		// A day moved on its own is still the day it was.
		expect(starts(endSeries(ics, '2026-11-03T17:30:00', true))).toContain('2026-11-04T03:00');
		expect(endSeries(ics, '2026-10-06T17:30:00', false)).toBeNull();
		expect(starts(endSeries(ics, '2026-10-06T17:30:00', true))).toEqual([DAYS[0]]);
	});
	it('ends by the day when it is all day', () => {
		const ics = res(
			...['BEGIN:VEVENT', 'UID:t', 'SUMMARY:Trash', 'DTSTART;VALUE=DATE:20261006', 'DTEND;VALUE=DATE:20261007'],
			...['RRULE:FREQ=DAILY;UNTIL=20261020', 'END:VEVENT'],
		);
		expect(starts(endSeries(ics, '2026-10-08', false))).toEqual(['2026-10-06', '2026-10-07']);
		expect(starts(endSeries(ics, '2026-10-08', true))).toEqual(['2026-10-06', '2026-10-07', '2026-10-08']);
	});
	it('makes one like it, with its alarm, category and map pin', () => {
		const d = {
			title: 'Soccer',
			allDay: false,
			start: '2026-10-28T00:30:00Z',
			end: '2026-10-28T01:30:00Z',
			location: 'Park',
			notes: null,
			repeat: { freq: 'weekly' as const, every: 2, until: '2026-11-30', timeZone: zone },
		};
		const made = eventLike(soccer(), 'new', d);
		expect(made).toContain('TRIGGER:-PT30M');
		expect(made).toContain('CATEGORIES:Sport');
		expect(made).toContain('geo:1,2');
		expect(made.match(/LOCATION:Park/g)).toHaveLength(1);
		expect(made).not.toContain('UID:s');
		expect(starts(made)).toEqual(['2026-10-28T00:30', '2026-11-11T01:30', '2026-11-25T01:30']);
		expect(eventLike(soccer(), 'new', { ...d, location: 'Gym' })).not.toContain('geo');
	});
	it('starts repeating, on its own clock, keeping the rest', () => {
		const one = res(
			...['BEGIN:VEVENT', 'UID:d', 'SUMMARY:Dentist', 'DTSTART:20261007T003000Z', 'DTEND:20261007T013000Z'],
			...['CATEGORIES:Health', 'END:VEVENT'],
		);
		const made = addRule(one, {
			title: 'Dentist',
			allDay: false,
			start: '2026-10-07T00:30:00Z',
			end: '2026-10-07T01:30:00Z',
			location: null,
			notes: null,
			repeat: { freq: 'weekly', every: 1, until: '2026-11-10', timeZone: zone },
		});
		expect(starts(made)).toEqual(DAYS);
		expect(made).toContain('UID:d');
		expect(made).toContain('CATEGORIES:Health');
		expect(made.match(/BEGIN:VTIMEZONE/g)).toHaveLength(1);
	});
	it('with guests, or a rule of its own, is for its calendar to change', () => {
		expect(readRule(soccer()).repeat).toMatchObject({ freq: 'weekly', until: '2026-11-10', timeZone: zone });
		expect(readRule(soccer().replace('LOCATION', 'ATTENDEE:mailto:a@b.c\r\nLOCATION')).why).toMatch(/guests/);
		expect(readRule(soccer('FREQ=MONTHLY;BYDAY=1TU')).why).toBeTruthy();
		expect(readRule(soccer('FREQ=WEEKLY\r\nRDATE:20270101T000000Z')).why).toBeTruthy();
	});
});

const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => {
	for (const a of apps.splice(0)) await a.close();
});

/** A pretend iCloud; `fail` says which calls break, and whether the change got there first. */
async function icloud(ics = soccer()) {
	let n = 0;
	const files = new Map<string, { data: string; etag: string }>();
	const put = (href: string, data: string) => files.set(href, { data, etag: `"${++n}"` });
	put(SOCCER, ics);
	put(
		DENTIST,
		res('BEGIN:VEVENT', 'UID:d', 'SUMMARY:Dentist', 'DTSTART:20261007T003000Z', 'DTEND:20261007T013000Z', 'END:VEVENT'),
	);
	const net = { writes: 0, reads: 0, failWrite: 0, lost: false, failReadsAfter: false, race: 0 };
	const source: CalendarSource & CalendarWriter = {
		id: 'icloud',
		listCalendars: async () => [{ remoteId: CAL, name: 'Home' }],
		fetchRange: async (_cal, from, to) =>
			[...files].flatMap(([href, r]) => expandCalendarData(r.data, href, r.etag, from, to)),
		getEvent: async (href) => {
			if (net.failReadsAfter && net.writes >= net.failWrite) throw new Error('offline');
			return files.get(href) ?? null;
		},
		writeEvent: async (href, etag, data) => {
			const which = ++net.writes;
			if (which === net.race) put(SOCCER, files.get(SOCCER)!.data.replace('SUMMARY:Soccer', 'SUMMARY:Futsal'));
			const broken = which === net.failWrite;
			if (broken && !net.lost) throw new Error('offline');
			const there = files.get(href);
			if (etag ? there?.etag !== etag : !!there) return false;
			if (data === null) files.delete(href);
			else put(href, data);
			if (broken) throw new Error('offline');
			return true;
		},
	};
	const db = openDb(':memory:');
	const now = new Date('2026-10-05T12:00:00Z');
	const resync = () => syncOnce(db, source, now);
	await resync();
	db.prepare(`INSERT INTO members (id, name, color) VALUES ('m1', 'Ana', '#336699')`).run();
	const store = icalStore(source);
	const app = buildApp(db, { syncedEdits: { soon: () => {}, store: (): EventStore => store } });
	apps.push(app);
	const rows = (title = '%') =>
		db
			.prepare(
				`SELECT id, title, substr(start, 1, 16) AS start, remote_id AS rid, series_id AS series, location
         FROM events WHERE title LIKE ? AND sync_state != 'pending_delete' AND series_id != ? ORDER BY start`,
			)
			.all(title, title === 'Dentist' ? '' : DENTIST) as {
			id: string;
			title: string;
			start: string;
			rid: string;
			series: string;
			location: string | null;
		}[];
	const when = (title?: string) => rows(title).map((r) => r.start);
	const patch = (id: string, payload: object) =>
		app.inject({ method: 'PATCH', url: `/api/events/${id}`, payload: { scope: 'all', ...payload } });
	const rule = async (id: string) => (await app.inject(`/api/events/${id}/rule`)).json();
	return { db, app, files, put, net, rows, when, patch, rule, resync };
}
const biweekly = { freq: 'weekly', every: 2, until: '2026-11-30', timeZone: zone };
const SPLIT = [...DAYS.slice(0, 3), '2026-10-28T00:30', '2026-11-11T01:30', '2026-11-25T01:30'];

describe('changing how an iCloud event repeats', () => {
	it('changes this day and after, under the ids the sync gives, with what Sprig keeps on both', async () => {
		const { db, app, rows, when, patch, rule, resync, files } = await icloud();
		const day = rows()[3];
		expect(await rule(day.id)).toMatchObject({ repeat: { freq: 'weekly', until: '2026-11-10' }, why: null });
		await app.inject({ method: 'PUT', url: `/api/events/${day.id}/alert`, payload: { minutes: 15 } });
		await app.inject({ method: 'PUT', url: `/api/events/${day.id}/special`, payload: { special: true } });
		await app.inject({ method: 'PUT', url: `/api/events/${day.id}/people`, payload: { memberIds: ['m1'] } });
		await app.inject({
			method: 'PUT',
			url: `/api/events/${day.id}/checklist`,
			payload: { items: [{ title: 'Boots' }] },
		});
		const got = await patch(day.id, { repeat: biweekly, title: 'Training' });
		expect(got.statusCode).toBe(200);
		expect(got.json()).toMatchObject({
			title: 'Training',
			repeats: true,
			special: true,
			memberIds: ['m1'],
			checklist: [{ title: 'Boots' }],
		});
		expect(when()).toEqual(SPLIT);
		const shown = rows();
		await resync();
		expect(rows()).toEqual(shown);
		expect(when('Soccer')).toEqual(DAYS.slice(0, 3));
		expect(files.size).toBe(3);
		expect(db.prepare('SELECT COUNT(*) n FROM event_alerts').get()).toEqual({ n: 2 });
		expect((await rule(rows()[0].id)).repeat).toMatchObject({ freq: 'weekly', until: '2026-10-26' });
	});

	it('from its first day, replaces it, and what Sprig keeps moves', async () => {
		const { db, app, rows, when, patch, resync, files } = await icloud();
		const day = rows()[0];
		await app.inject({ method: 'PUT', url: `/api/events/${day.id}/alert`, payload: { minutes: 15 } });
		const got = await patch(day.id, { repeat: biweekly });
		expect(got.statusCode).toBe(200);
		expect(when()).toEqual([DAYS[0], DAYS[2], DAYS[4], '2026-11-18T01:30']);
		expect(db.prepare('SELECT key FROM event_alerts').all()).toEqual([{ key: got.json().planKey }]);
		const shown = rows();
		await resync();
		expect(rows()).toEqual(shown);
		expect(files.has(SOCCER)).toBe(false);
	});

	it('only when it stops is the same event, longer, shorter or for good', async () => {
		const { rows, when, patch, resync, files, rule } = await icloud();
		const day = rows()[2];
		const weekly = { freq: 'weekly', every: 1, timeZone: zone };
		await patch(day.id, { repeat: { ...weekly, until: '2026-10-27' } });
		await resync();
		expect(when()).toEqual(DAYS.slice(0, 4));
		await patch(day.id, { repeat: { ...weekly, until: '2026-11-17' } });
		await resync();
		expect(when()).toEqual([...DAYS, '2026-11-18T01:30']);
		await patch(day.id, { repeat: weekly });
		await resync();
		expect(when().length).toBeGreaterThan(50);
		expect((await rule(day.id)).repeat.until).toBeUndefined();
		expect(files.size).toBe(2);
		expect(rows()[2].id).toBe(day.id);
	});

	it('never again stops it after this day, and what else changed is that day only', async () => {
		const { rows, when, patch, resync, db } = await icloud();
		const day = rows()[2];
		const got = await patch(day.id, { repeat: null, title: 'Last one' });
		expect(got.json()).toMatchObject({ id: day.id, title: 'Last one' });
		expect(when()).toEqual(DAYS.slice(0, 3));
		await resync();
		expect(when()).toEqual(DAYS.slice(0, 3));
		expect(rows().map((r) => r.title)).toEqual(['Soccer', 'Soccer', 'Last one']);
		expect(db.prepare('SELECT op FROM event_outbox').all()).toEqual([{ op: 'update' }]);
	});

	it('makes an ordinary event repeat: the same one', async () => {
		const { rows, patch, resync, files, rule, when } = await icloud();
		const one = rows('Dentist')[0];
		expect(await rule(one.id)).toEqual({ repeat: null, why: null });
		const got = await patch(one.id, {
			repeat: { freq: 'weekly', every: 1, until: '2026-11-10', timeZone: zone },
			location: '1 Main St',
		});
		expect(got.json()).toMatchObject({ repeats: true, location: '1 Main St' });
		const shown = rows('Dentist');
		await resync();
		expect(when('Dentist')).toEqual(DAYS);
		expect(rows('Dentist')).toEqual(shown);
		expect(files.size).toBe(2);
	});

	it('refuses guests, odd rules, a bad rule, and while its last change is being saved', async () => {
		const guests = await icloud(soccer().replace('LOCATION', 'ATTENDEE:mailto:a@b.c\r\nLOCATION'));
		expect((await guests.patch(guests.rows()[2].id, { repeat: biweekly })).statusCode).toBe(409);
		expect(guests.net.writes).toBe(0);
		const odd = await icloud(soccer('FREQ=WEEKLY;COUNT=6'));
		expect((await odd.rule(odd.rows()[2].id)).why).toBeTruthy();
		expect((await odd.patch(odd.rows()[2].id, { repeat: null })).statusCode).toBe(409);
		expect(odd.net.writes).toBe(0);
		const fine = await icloud();
		expect((await fine.patch(fine.rows()[2].id, { repeat: { ...biweekly, days: [4] } })).statusCode).toBe(400);
		await fine.patch(fine.rows()[2].id, { title: 'Match', scope: 'one' });
		expect((await fine.patch(fine.rows()[3].id, { repeat: biweekly })).statusCode).toBe(409);
		expect(fine.net.writes).toBe(0);
	});
});

describe('when it goes wrong partway', () => {
	const whole = async (t: Awaited<ReturnType<typeof icloud>>) => {
		t.net.failWrite = t.net.race = 0;
		t.net.failReadsAfter = false;
		await t.resync();
		return t.when();
	};
	const change = (t: Awaited<ReturnType<typeof icloud>>) => t.patch(t.rows()[3].id, { repeat: biweekly });

	it('the new one could not be made: nothing changed', async () => {
		const t = await icloud();
		t.net.failWrite = 1;
		expect((await change(t)).statusCode).toBe(503);
		expect(t.when()).toEqual(DAYS);
		expect(await whole(t)).toEqual(DAYS);
	});
	it('it was made but the answer was lost: taken back', async () => {
		const t = await icloud();
		Object.assign(t.net, { failWrite: 1, lost: true });
		expect((await change(t)).statusCode).toBe(503);
		expect(await whole(t)).toEqual(DAYS);
	});
	it('the old one could not be ended: the new one is taken back', async () => {
		const t = await icloud();
		t.net.failWrite = 2;
		expect((await change(t)).statusCode).toBe(503);
		expect(await whole(t)).toEqual(DAYS);
	});
	it('the old one was ended but the answer was lost: it is done', async () => {
		const t = await icloud();
		Object.assign(t.net, { failWrite: 2, lost: true });
		expect((await change(t)).statusCode).toBe(200);
		expect(t.when()).toEqual(SPLIT);
		expect(await whole(t)).toEqual(SPLIT);
	});
	it('it cannot be known whether it was ended: both stay, so no day is ever lost', async () => {
		for (const lost of [true, false]) {
			const t = await icloud();
			Object.assign(t.net, { failWrite: 2, lost, failReadsAfter: true });
			const got = await change(t);
			expect(got.statusCode).toBe(503);
			expect(got.json().error).toMatch(/twice/);
			const now = await whole(t);
			for (const d of SPLIT) expect(now).toContain(d);
		}
	});
	it('someone changed it meanwhile: theirs stays, and the new one is taken back', async () => {
		const t = await icloud();
		t.net.race = 2;
		expect((await change(t)).statusCode).toBe(409);
		expect(await whole(t)).toEqual(DAYS);
		expect(t.rows().every((r) => r.title === 'Futsal')).toBe(true);
	});
	it('it is gone, or cannot be read: nothing changed', async () => {
		const t = await icloud();
		t.net.failReadsAfter = true;
		expect((await change(t)).statusCode).toBe(503);
		t.net.failReadsAfter = false;
		t.files.delete(SOCCER);
		expect((await change(t)).statusCode).toBe(409);
		expect(t.files.size).toBe(1);
	});
});

describe('changing how a Google event repeats', () => {
	type Ev = Record<string, unknown> & { id: string; etag: string };
	async function google(over: object = {}) {
		const evs = new Map<string, Ev>();
		const add = (e: Record<string, unknown> & { id: string }) => evs.set(e.id, { ...e, etag: '"1"' } as Ev);
		const at = (t: string) => ({ dateTime: t, timeZone: zone });
		add({
			id: 'soc',
			summary: 'Soccer',
			start: at('2026-10-06T17:30:00-07:00'),
			end: at('2026-10-06T18:30:00-07:00'),
			recurrence: ['EXDATE;TZID=America/Los_Angeles:20261013T173000', 'RRULE:FREQ=WEEKLY;UNTIL=20261111T075959Z'],
			reminders: { useDefault: false, overrides: [{ method: 'popup', minutes: 30 }] },
			colorId: '5',
			...over,
		});
		add({
			id: 'one',
			summary: 'Dentist',
			start: at('2026-10-06T17:30:00-07:00'),
			end: at('2026-10-06T18:30:00-07:00'),
		});
		const days = DAYS.filter((_, i) => i !== 1).map((d) => `${d}:00Z`);
		const calls: { method: string; id?: string; body?: Record<string, unknown>; ifMatch?: string }[] = [];
		const fail = { patch: false };
		const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
		const fetchImpl = (async (url: string, init: RequestInit = {}) => {
			const path = decodeURIComponent(new URL(url).pathname.replace('/calendar/v3', ''));
			const method = init.method ?? 'GET';
			const body = init.body ? JSON.parse(String(init.body)) : undefined;
			if (path === '/users/me/calendarList')
				return json({ items: [{ id: 'a@b.c', summary: 'A', accessRole: 'owner', primary: true }] });
			const id = path.split('/')[4];
			const ifMatch = (init.headers as Record<string, string>)['if-match'];
			if (method !== 'GET') calls.push({ method, id, body, ifMatch });
			if (!id && method === 'GET') {
				const instances = days.map((d) => ({
					id: `soc_${d.replace(/[-:]/g, '')}`,
					etag: '"1"',
					summary: 'Soccer',
					recurringEventId: 'soc',
					start: { dateTime: d },
					end: { dateTime: new Date(Date.parse(d) + 3_600_000).toISOString() },
				}));
				return json({ items: [...instances, evs.get('one')] });
			}
			if (method === 'POST') {
				add(body);
				return json(body);
			}
			const e = evs.get(id);
			if (!e) return json({}, 404);
			if (method === 'GET') return json(e);
			if (ifMatch !== e.etag) return json({}, 412);
			if (method === 'PATCH' && fail.patch) return json({ error: 'backend' }, 500);
			if (method === 'DELETE') {
				evs.delete(id);
				return new Response(null, { status: 204 });
			}
			evs.set(id, { ...e, ...body, etag: '"2"' });
			return json(evs.get(id));
		}) as typeof fetch;
		const oauth = {
			accessToken: async () => ({
				token: 't',
				expiresAt: Date.now() + 3_600_000,
				scope: 'https://www.googleapis.com/auth/calendar.events',
			}),
		} as unknown as GoogleOAuth;
		const source = new GoogleSource('google:1', null, 'a@b.c', 'r', oauth, fetchImpl);
		const db = openDb(':memory:');
		await syncOnce(db, source, new Date('2026-10-05T12:00:00Z'));
		const keys: string[] = [];
		const app = buildApp(db, {
			syncedEdits: { soon: () => {}, store: (k) => (keys.push(k), k === 'google:1' ? source.store : null) },
		});
		apps.push(app);
		const rows = (title = 'Soccer') =>
			db.prepare('SELECT id, remote_id AS rid, start FROM events WHERE title = ? ORDER BY start').all(title) as {
				id: string;
				rid: string;
				start: string;
			}[];
		const patch = (id: string, payload: object) =>
			app.inject({ method: 'PATCH', url: `/api/events/${id}`, payload: { scope: 'all', ...payload } });
		const rule = async (id: string) => (await app.inject(`/api/events/${id}/rule`)).json();
		return { evs, calls, fail, rows, patch, rule, keys };
	}

	it('splits it: a new one with its reminders and color, and the old one ended just before', async () => {
		const { evs, calls, rows, patch, rule } = await google();
		const day = rows()[2];
		expect((await rule(day.id)).repeat).toMatchObject({ freq: 'weekly', until: '2026-11-10', timeZone: zone });
		const got = await patch(day.id, { repeat: biweekly });
		expect(got.statusCode).toBe(200);
		const [post, end] = calls;
		expect(post.body).toMatchObject({
			summary: 'Soccer',
			colorId: '5',
			reminders: { overrides: [{ minutes: 30 }] },
			start: { dateTime: '2026-10-28T00:30:00.000Z', timeZone: zone },
			recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20261201T075959Z'],
		});
		expect(end).toMatchObject({ method: 'PATCH', id: 'soc', ifMatch: '"1"' });
		expect(evs.get('soc')!.recurrence).toEqual([
			'EXDATE;TZID=America/Los_Angeles:20261013T173000',
			'RRULE:FREQ=WEEKLY;UNTIL=20261028T002959Z',
		]);
		const made = rows().slice(2);
		expect(made.map((r) => r.rid)).toEqual(
			['20261028T003000Z', '20261111T013000Z', '20261125T013000Z'].map((d) => `${post.body!.id}#${post.body!.id}_${d}`),
		);
		expect(got.json().id).toBe(made[0].id);
	});

	it('replaces it from its first day; stops it; changes only when it stops', async () => {
		const first = await google();
		await first.patch(first.rows()[0].id, { repeat: biweekly });
		expect(first.evs.has('soc')).toBe(false);
		const stop = await google();
		await stop.patch(stop.rows()[2].id, { repeat: null });
		expect(stop.calls).toHaveLength(1);
		expect((stop.evs.get('soc')!.recurrence as string[])[1]).toBe('RRULE:FREQ=WEEKLY;UNTIL=20261028T003000Z');
		const until = await google();
		await until.patch(until.rows()[2].id, { repeat: { freq: 'weekly', every: 1, timeZone: zone } });
		expect((until.evs.get('soc')!.recurrence as string[])[1]).toBe('RRULE:FREQ=WEEKLY');
		expect(until.calls).toHaveLength(1);
	});

	it('makes an ordinary event repeat', async () => {
		const { evs, rows, patch } = await google();
		const got = await patch(rows('Dentist')[0].id, { repeat: biweekly });
		expect(got.json().repeats).toBe(true);
		expect(evs.get('one')).toMatchObject({
			start: { date: null, dateTime: '2026-10-07T00:30:00.000Z', timeZone: zone },
			recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20261201T075959Z'],
		});
	});

	it('takes the new one back when the old one cannot be ended', async () => {
		const { evs, fail, rows, patch } = await google();
		fail.patch = true;
		const was = rows();
		expect((await patch(was[2].id, { repeat: biweekly })).statusCode).toBe(503);
		expect([...evs.keys()].sort()).toEqual(['one', 'soc']);
		expect(rows()).toEqual(was);
	});

	it('leaves guests, video calls and odd rules to Google', async () => {
		for (const over of [
			{ attendees: [{ self: true }, { email: 'x@y.z' }] },
			{ conferenceData: {} },
			{ recurrence: ['RRULE:FREQ=WEEKLY;COUNT=6'] },
			{ recurrence: ['RRULE:FREQ=WEEKLY', 'RDATE:20270101T000000Z'] },
		]) {
			const { calls, rows, patch, rule } = await google(over);
			expect((await rule(rows()[2].id)).why).toBeTruthy();
			expect((await patch(rows()[2].id, { repeat: biweekly })).statusCode).toBe(409);
			expect(calls).toEqual([]);
		}
	});
});
