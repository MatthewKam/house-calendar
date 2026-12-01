import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sendDue, type Alert, type Pusher } from './push.ts';
import { household } from './testing.ts';
import { firstAhead } from '../shared/specialReminders.ts';

function setup() {
	const sent: Alert[] = [];
	const pusher: Pusher = { publicKey: 'k', send: async (_sub, alert) => void sent.push(alert) };
	const { db, call } = household([{ id: 'alex', name: 'Alex Kim' }], { push: pusher });
	db.prepare(`UPDATE members SET birthdate = '1990-11-26' WHERE id = 'alex'`).run();
	return { db, call, pusher, sent };
}

/** A phone in Los Angeles, with alerts on since long ago. */
async function phone(db: ReturnType<typeof setup>['db'], call: ReturnType<typeof setup>['call']) {
	await call('POST', '/api/push', {
		subscription: { endpoint: 'https://push.test/a', keys: { p256dh: 'p', auth: 'a' } },
		timeZone: 'America/Los_Angeles',
	});
	db.prepare(`UPDATE push_devices SET created_at = '2026-01-01T00:00:00.000Z'`).run();
}

/** One of your own at 8, with nothing to pack: what every reminder was before. */
const plain = { time: null, pack: false, itemId: null, memberId: null, setBy: null, mine: true };

/** How long before: a number of days (or `unit`s); 0, on the day. */
const before = (amount: number, unit = 'day') => (amount ? { amount, unit } : null);

// Before all the days below: a day gone by takes no new reminders.
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T18:00:00Z') }));
afterEach(() => void vi.useRealTimers());

describe('special day reminders', () => {
	it('keeps yours, several on a day, each with what to do, and takes one off', async () => {
		const { call } = setup();
		const add = (n: number, note?: string, unit?: string) =>
			call('POST', '/api/special-reminders', {
				key: 'birthday:alex',
				name: "Alex's birthday",
				before: before(n, unit),
				note,
			});
		const present = (await add(1, 'Pick up a present', 'week')).body.id as string;
		expect((await add(1, 'Get flowers')).status).toBe(201);
		expect((await add(13, undefined, 'week')).status).toBe(400);
		expect((await add(2, undefined, 'fortnight')).status).toBe(400);
		expect((await call('GET', '/api/special-reminders')).body).toEqual([
			{ id: present, key: 'birthday:alex', before: { amount: 1, unit: 'week' }, note: 'Pick up a present', ...plain },
			{
				id: expect.any(String),
				key: 'birthday:alex',
				before: { amount: 1, unit: 'day' },
				note: 'Get flowers',
				...plain,
			},
		]);
		expect((await call('DELETE', `/api/special-reminders/${present}`)).status).toBe(204);
		expect((await call('DELETE', `/api/special-reminders/${present}`)).status).toBe(404);
		expect((await call('GET', '/api/special-reminders')).body).toHaveLength(1);
	});

	it('sends a week before a holiday at 8 in the morning, once, and again next year', async () => {
		const { db, call, pusher, sent } = setup();
		await phone(db, call);
		await call('POST', '/api/special-reminders', {
			key: 'holiday:Thanksgiving',
			name: 'Thanksgiving',
			before: before(1, 'week'),
		});
		// Thanksgiving 2026 is Thursday 26 November; a week before, 8 AM in Los Angeles, is 16:00 UTC.
		await sendDue(db, pusher, new Date('2026-11-19T15:59:00Z'));
		expect(sent).toEqual([]);
		await sendDue(db, pusher, new Date('2026-11-19T16:01:00Z'));
		await sendDue(db, pusher, new Date('2026-11-19T17:00:00Z'));
		expect(sent).toEqual([
			{ title: '🦃 Thanksgiving is in a week', body: 'Thursday, November 26', url: '/#today', tag: expect.any(String) },
		]);
		// 2027's is the 25th.
		await sendDue(db, pusher, new Date('2027-11-18T16:01:00Z'));
		expect(sent).toHaveLength(2);
	});

	it('sends each of a birthday’s reminders, with what to do', async () => {
		const { db, call, pusher, sent } = setup();
		await phone(db, call);
		const add = (n: number, note?: string, unit?: string) =>
			call('POST', '/api/special-reminders', {
				key: 'birthday:alex',
				name: "Alex's birthday",
				before: before(n, unit),
				note,
			});
		await add(1, 'Plan the party', 'month');
		await add(1, 'Pick up a present', 'week');
		await add(1, 'Get flowers');
		await add(0);
		await sendDue(db, pusher, new Date('2026-10-26T15:01:00Z'));
		await sendDue(db, pusher, new Date('2026-11-19T16:01:00Z'));
		await sendDue(db, pusher, new Date('2026-11-25T16:01:00Z'));
		await sendDue(db, pusher, new Date('2026-11-26T16:01:00Z'));
		expect(sent.map((a) => [a.title, a.body])).toEqual([
			["🎂 Alex's birthday is in a month", 'Plan the party · Thursday, November 26'],
			["🎂 Alex's birthday is in a week", 'Pick up a present · Thursday, November 26'],
			["🎂 Alex's birthday is tomorrow", 'Get flowers · Thursday, November 26'],
			["🎂 Alex's birthday is today", 'Thursday, November 26'],
		]);
	});

	it('sends the day before an event marked special', async () => {
		const { db, call, pusher, sent } = setup();
		await phone(db, call);
		const ev = await call('POST', '/api/events', {
			title: 'Zoo trip',
			allDay: true,
			start: '2026-12-05',
			end: '2026-12-06',
			memberIds: [],
			special: true,
		});
		expect(ev.status).toBe(201);
		await call('POST', '/api/special-reminders', { key: 'event:Zoo trip', name: 'Zoo trip', before: before(1) });
		await sendDue(db, pusher, new Date('2026-12-04T16:01:00Z'));
		expect(sent.map((a) => a.title)).toEqual(['⭐ Zoo trip is tomorrow']);
	});

	it('sends before an event, every time it repeats, by days or hours', async () => {
		const { db, call, pusher, sent } = setup();
		await phone(db, call);
		// Jiu jitsu, Fridays at 5:30 PM in Los Angeles: two of its repeats, as a synced series.
		const ev = (
			await call('POST', '/api/events', {
				title: 'Jiu jitsu',
				allDay: false,
				start: '2026-11-21T01:30:00.000Z',
				end: '2026-11-21T02:30:00.000Z',
				memberIds: [],
			})
		).body;
		expect(ev.planKey).toBe(`series:local:${ev.id}`);
		db.prepare(`UPDATE events SET series_id = 'jj' WHERE id = ?`).run(ev.id);
		db.prepare(
			`INSERT INTO events (id, calendar_id, series_id, title, all_day, start, end)
      VALUES ('jj2', 'local', 'jj', 'Jiu jitsu', 0, '2026-11-28T01:30:00.000Z', '2026-11-28T02:30:00.000Z')`,
		).run();
		const add = (b: object) =>
			call('POST', '/api/special-reminders', { key: 'series:local:jj', name: 'Jiu jitsu', before: null, ...b });
		expect((await add({ before: before(1), note: 'Wash the gi' })).status).toBe(201);
		expect((await add({ before: before(2, 'hour'), note: 'Pack the bag' })).status).toBe(201);
		expect(
			(
				await call('POST', '/api/special-reminders', {
					key: 'date:2026-11-20',
					name: 'x',
					before: before(1, 'hour'),
				})
			).status,
		).toBe(400);
		expect(
			(await call('GET', '/api/special-reminders')).body.map((r: { before: { unit: string } }) => r.before.unit),
		).toEqual(['day', 'hour']);
		// An iCloud event's key is long (its calendar's address and the event's id): over 200 is fine.
		const icloud = `series:https://p123-caldav.icloud.com/123456789/calendars/${'a'.repeat(100)}/:${'b'.repeat(90)}`;
		expect(icloud.length).toBeGreaterThan(200);
		const long = await call('POST', '/api/special-reminders', { key: icloud, name: 'Jiu jitsu', before: null });
		expect(long.status).toBe(201);
		await call('DELETE', `/api/special-reminders/${long.body.id}`);
		for (const at of ['2026-11-19T16:01:00Z', '2026-11-20T23:31:00Z', '2026-11-26T16:01:00Z', '2026-11-27T23:31:00Z'])
			await sendDue(db, pusher, new Date(at));
		expect(sent.map((a) => [a.title, a.body])).toEqual([
			['📅 Jiu jitsu is tomorrow', 'Wash the gi · Friday, November 20, 5:30 PM'],
			['📅 Jiu jitsu is in 2 hours', 'Pack the bag · 5:30 PM'],
			['📅 Jiu jitsu is tomorrow', 'Wash the gi · Friday, November 27, 5:30 PM'],
			['📅 Jiu jitsu is in 2 hours', 'Pack the bag · 5:30 PM'],
		]);
	});

	it('sends on one day of the calendar, by what to do then, just the once', async () => {
		const { db, call, pusher, sent } = setup();
		await phone(db, call);
		const add = (n: number, note?: string) =>
			call('POST', '/api/special-reminders', {
				key: 'date:2026-12-12',
				name: 'Saturday, December 12',
				before: before(n),
				note,
			});
		expect((await add(2, 'Book the bounce house')).status).toBe(201);
		await add(0);
		await sendDue(db, pusher, new Date('2026-12-10T16:01:00Z'));
		await sendDue(db, pusher, new Date('2026-12-12T16:01:00Z'));
		await sendDue(db, pusher, new Date('2027-12-10T16:01:00Z'));
		expect(sent.map((a) => [a.title, a.body])).toEqual([
			['📅 Book the bounce house', 'In 2 days · Saturday, December 12'],
			['📅 Reminder', 'Today · Saturday, December 12'],
		]);
		expect((await call('POST', '/api/special-reminders', { key: 'someday', name: 'x', before: null })).status).toBe(
			400,
		);
	});

	it("saves a new event's reminders with it, and sends them", async () => {
		const { db, call, pusher, sent } = setup();
		await phone(db, call);
		const make = (extra: object) =>
			call('POST', '/api/events', {
				title: 'Recital',
				allDay: false,
				start: '2026-10-10T01:00:00.000Z',
				end: '2026-10-10T02:00:00.000Z',
				memberIds: [],
				...extra,
			});
		const ev = await make({ reminders: [{ before: before(1), note: 'Get flowers' }, { before: before(2, 'hour') }] });
		expect(ev.status).toBe(201);
		expect((await call('GET', '/api/special-reminders')).body).toEqual([
			{ id: expect.any(String), key: ev.body.planKey, before: before(1), note: 'Get flowers', ...plain },
			{ id: expect.any(String), key: ev.body.planKey, before: before(2, 'hour'), note: null, ...plain },
		]);
		await sendDue(db, pusher, new Date('2026-10-08T15:01:00Z'));
		await sendDue(db, pusher, new Date('2026-10-09T23:01:00Z'));
		expect(sent.map((a) => a.title)).toEqual(['📅 Recital is tomorrow', '📅 Recital is in 2 hours']);
		// One that can't be: no event either.
		const count = () => (db.prepare('SELECT COUNT(*) n FROM events').get() as { n: number }).n;
		const was = count();
		const day = { allDay: true, start: '2026-10-10', end: '2026-10-11' };
		expect((await make({ ...day, reminders: [{ before: before(2, 'hour') }] })).status).toBe(400);
		expect((await make({ reminders: [{ before: before(13, 'week') }] })).status).toBe(400);
		expect(count()).toBe(was);
	});

	it('takes none on a one-off day or event gone by; what comes round again is fine', async () => {
		const { db, call } = setup();
		const add = async (key: string) =>
			(await call('POST', '/api/special-reminders', { key, name: 'x', before: null })).status;
		const event = async (start: string, end: string, allDay = false) =>
			(await call('POST', '/api/events', { title: 'x', allDay, start, end, memberIds: [] })).body;
		const past = await event('2026-10-01T17:00:00.000Z', '2026-10-01T19:00:00.000Z');
		const soon = await event('2026-10-01T18:30:00.000Z', '2026-10-01T19:00:00.000Z');
		const pastDay = await event('2026-09-29', '2026-09-30', true);
		const repeat = await event('2026-09-20T17:00:00.000Z', '2026-09-20T18:00:00.000Z');
		db.prepare(`UPDATE events SET remote_id = 'x.ics#20260920' WHERE id = ?`).run(repeat.id);
		expect(await add(past.planKey)).toBe(400);
		expect(await add(pastDay.planKey)).toBe(400);
		expect(await add('date:2026-09-29')).toBe(400);
		expect(await add(soon.planKey)).toBe(201);
		expect(await add(repeat.planKey)).toBe(201);
		expect(await add('birthday:alex')).toBe(201);
		expect(await add('date:2026-10-01')).toBe(201);
		expect(await add('date:2026-10-02')).toBe(201);
		// Yesterday isn't over in every time zone until noon UTC today.
		vi.setSystemTime(new Date('2026-10-01T11:59:00Z'));
		expect(await add('date:2026-09-30')).toBe(201);
		vi.setSystemTime(new Date('2026-10-01T12:00:00Z'));
		expect(await add('date:2026-09-30')).toBe(400);
	});
});

describe('what a one-off form opens on', () => {
	const at = (h: number, m = 0) => new Date(2026, 9, 1, h, m);
	const start = at(17).toISOString();
	it('the day before, else on the day until 8, else an hour before an event', () => {
		expect(firstAhead({ day: '2026-10-03' }, at(15))).toEqual({ amount: 1, unit: 'day' });
		expect(firstAhead({ day: '2026-10-02' }, at(15))).toBeNull();
		expect(firstAhead({ day: '2026-10-01' }, at(7, 59))).toBeNull();
		expect(firstAhead({ day: '2026-10-01' }, at(8))).toBeUndefined();
		expect(firstAhead({ day: '2026-09-30' }, at(7))).toBeUndefined();
		expect(firstAhead({ day: '2026-10-01', start }, at(15))).toEqual({ amount: 1, unit: 'hour' });
		expect(firstAhead({ day: '2026-10-01', start }, at(16))).toBeUndefined();
		// An event before 8 that's started.
		expect(firstAhead({ day: '2026-10-01', start: at(6).toISOString() }, at(7))).toBeUndefined();
	});
});
