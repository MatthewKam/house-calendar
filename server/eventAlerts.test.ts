import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alertChanges } from '../shared/eventAlerts.ts';
import { openDb } from './db.ts';
import { moveSeries } from './handover.ts';
import { sendDue, type Alert, type Pusher } from './push.ts';
import { household } from './testing.ts';

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T18:00:00Z') }));
afterEach(() => void vi.useRealTimers());

async function setup() {
	const sent: Alert[] = [];
	const pusher: Pusher = { publicKey: 'k', send: async (_sub, alert) => void sent.push(alert) };
	const { db, call } = household([{ id: 'alex', name: 'Alex Kim' }], { push: pusher });
	await call('POST', '/api/push', {
		subscription: { endpoint: 'https://push.test/a', keys: { p256dh: 'p', auth: 'a' } },
		timeZone: 'America/Los_Angeles',
	});
	const at = (iso: string) => sendDue(db, pusher, new Date(iso));
	const make = async (extra: object = {}) =>
		(
			await call('POST', '/api/events', {
				title: 'Recital',
				allDay: false,
				start: '2026-10-10T01:00:00.000Z',
				end: '2026-10-10T02:00:00.000Z',
				memberIds: [],
				...extra,
			})
		).body;
	return { db, call, sent, at, make };
}

describe('alerts on events', () => {
	it('saves one with a new event and sends it on time, once', async () => {
		const { call, sent, at, make } = await setup();
		const ev = await make({ alert: 15, location: 'Town hall' });
		expect((await call('GET', '/api/event-alerts')).body).toEqual([{ key: ev.planKey, minutes: 15 }]);
		await at('2026-10-10T00:44:59Z');
		expect(sent).toEqual([]);
		await at('2026-10-10T00:45:30Z');
		await at('2026-10-10T00:46:30Z');
		expect(sent.map((a) => [a.title, a.body])).toEqual([['📅 Recital', 'In 15 minutes · 6:00 PM · Town hall']]);
	});

	it('changes and comes off; a missed one is not sent late', async () => {
		const { call, sent, at, make } = await setup();
		const ev = await make({ alert: 0 });
		const set = async (minutes: number | null) => (await call('PUT', `/api/events/${ev.id}/alert`, { minutes })).status;
		expect(await set(120)).toBe(204);
		await at('2026-10-09T23:11:00Z');
		expect(await set(86_401)).toBe(400);
		expect(await set(null)).toBe(204);
		await at('2026-10-10T01:00:00Z');
		expect(sent).toEqual([]);
		expect((await call('GET', '/api/event-alerts')).body).toEqual([]);
		expect((await call('PUT', '/api/events/nope/alert', { minutes: 5 })).status).toBe(404);
	});

	it("comes 24 hours before a timed event, and at 8 in the morning for an all-day one's day before", async () => {
		const { sent, at, make } = await setup();
		await make({ alert: 1440 });
		await make({ title: 'Trip', allDay: true, start: '2026-10-20', end: '2026-10-21', alert: 1440 });
		await at('2026-10-09T01:00:30Z');
		await at('2026-10-19T14:59:00Z');
		await at('2026-10-19T15:00:30Z');
		expect(sent.map((a) => [a.title, a.body])).toEqual([
			['📅 Recital', 'In 1 day · Friday, October 9 at 6:00 PM'],
			['📅 Trip', 'Tomorrow · Tuesday, October 20'],
		]);
	});

	it('comes every time it repeats, and moves when a phone gives the event another id', async () => {
		const { db, call, sent, at, make } = await setup();
		const ev = await make({ alert: 5 });
		db.prepare(`UPDATE events SET series_id = 'new' WHERE id = ?`).run(ev.id);
		moveSeries(db, 'local', 'local', [[ev.id, 'new']]);
		db.prepare(
			`INSERT INTO events (id, calendar_id, series_id, title, all_day, start, end)
       VALUES ('r2', 'local', 'new', 'Recital', 0, '2026-10-17T01:00:00.000Z', '2026-10-17T02:00:00.000Z')`,
		).run();
		expect((await call('GET', '/api/event-alerts')).body).toEqual([{ key: 'series:local:new', minutes: 5 }]);
		await at('2026-10-10T00:55:30Z');
		await at('2026-10-17T00:55:30Z');
		expect(sent).toHaveLength(2);
	});

	it('can be several, each changed on its own', async () => {
		const { call, sent, at, make } = await setup();
		const ev = await make({ alerts: [15, 1440, 15] });
		const put = async (body: object) => (await call('PUT', `/api/events/${ev.id}/alert`, body)).status;
		const now = async () => (await call('GET', '/api/event-alerts')).body.map((a: { minutes: number }) => a.minutes);
		expect(await now()).toEqual([1440, 15]);
		await at('2026-10-09T01:00:30Z');
		await at('2026-10-10T00:45:30Z');
		expect(sent.map((a) => a.body.split(' · ')[0])).toEqual(['In 1 day', 'In 15 minutes']);
		expect(new Set(sent.map((a) => a.tag)).size).toBe(2);
		expect(await put({ was: null, minutes: 60 })).toBe(204);
		expect(await put({ was: 15, minutes: 30 })).toBe(204);
		// There already: the two become one. Gone already: nothing else goes with it.
		expect(await put({ was: 60, minutes: 30 })).toBe(204);
		expect(await put({ was: 15, minutes: null })).toBe(204);
		expect(await now()).toEqual([1440, 30]);
		for (const minutes of [5, 10, 20]) expect(await put({ was: null, minutes })).toBe(204);
		expect(await put({ was: null, minutes: 45 })).toBe(409);
		expect(await put({ was: 20, minutes: 45 })).toBe(204);
		expect(await now()).toEqual([1440, 45, 30, 10, 5]);
		expect(
			(
				await call('POST', '/api/events', {
					title: 'x',
					allDay: true,
					start: '2026-10-20',
					end: '2026-10-21',
					memberIds: [],
					alerts: [0, 1, 2, 3, 4, 5],
				})
			).status,
		).toBe(400);
	});

	it('an older app changes the first and leaves the rest', async () => {
		const { call, make } = await setup();
		const ev = await make({ alerts: [15, 1440] });
		const now = async () => (await call('GET', '/api/event-alerts')).body.map((a: { minutes: number }) => a.minutes);
		await call('PUT', `/api/events/${ev.id}/alert`, { minutes: 60 });
		expect(await now()).toEqual([60, 15]);
		await call('PUT', `/api/events/${ev.id}/alert`, { minutes: null });
		expect(await now()).toEqual([15]);
	});

	it('comes once when ones within a day are on an all-day event', async () => {
		const { sent, at, make } = await setup();
		await make({ title: 'Trip', allDay: true, start: '2026-10-20', end: '2026-10-21', alerts: [15, 30] });
		await at('2026-10-20T15:00:30Z');
		expect(sent.map((a) => a.body)).toEqual(['Today · Tuesday, October 20']);
	});

	it('all go along when a phone gives the event another id', async () => {
		const { db, call, make } = await setup();
		const ev = await make({ alerts: [5, 60] });
		moveSeries(db, 'local', 'local', [[ev.id, 'new']]);
		expect((await call('GET', '/api/event-alerts')).body).toEqual([
			{ key: 'series:local:new', minutes: 60 },
			{ key: 'series:local:new', minutes: 5 },
		]);
	});

	it('stays through the upgrade to several', () => {
		const dir = mkdtempSync(join(tmpdir(), 'sprig-db-'));
		try {
			const file = join(dir, 'calendar.db');
			const old = openDb(file, 87);
			old.exec(`INSERT INTO event_alerts VALUES ('alex', 'series:local:e', 15), ('', 'series:local:e', 60)`);
			old.close();
			const db = openDb(file);
			expect(db.prepare('SELECT * FROM event_alerts ORDER BY minutes').all()).toEqual([
				{ member_id: 'alex', key: 'series:local:e', minutes: 15 },
				{ member_id: '', key: 'series:local:e', minutes: 60 },
			]);
			db.close();
		} finally {
			rmSync(dir, { recursive: true });
		}
	});
});

it('works out one change at a time', () => {
	expect(alertChanges([15, 60], [60, 30, 5])).toEqual([
		{ was: 15, minutes: 30 },
		{ was: null, minutes: 5 },
	]);
	expect(alertChanges([15], [])).toEqual([{ was: 15, minutes: null }]);
	expect(alertChanges([1, 2], [2, 1])).toEqual([]);
});
