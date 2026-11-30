import { describe, expect, it } from 'vitest';
import { sendDue, type Alert, type Pusher } from './push.ts';
import { household } from './testing.ts';

const ZONE = 'America/Los_Angeles';
// Friday 4 December 2026; Los Angeles is 8 hours behind.
const DAY = '2026-12-04';
const at = (h: number, m = 0, day = 4) => new Date(Date.UTC(2026, 11, day, h + 8, m));
const days = [0, 1, 2, 3, 4, 5, 6];

function setup() {
	const { db, call } = household([
		{ id: 'dad', name: 'Dad', birthdate: '1988-01-01' },
		{ id: 'mom', name: 'Mom' },
		{ id: 'sam', name: 'Sam', birthdate: '2021-03-01' },
	]);
	let sent: string[] = [];
	const alerts: Alert[] = [];
	const pusher: Pusher = {
		publicKey: 'k',
		async send(sub, alert) {
			sent.push(sub.endpoint);
			alerts.push(alert);
		},
	};
	const device = (who: string, zone = ZONE) =>
		db
			.prepare(
				`INSERT INTO push_devices (id, endpoint, subscription, member_id, time_zone, created_at)
        VALUES (@who, @who, @sub, @who, @zone, '2026-01-01T00:00:00Z')`,
			)
			.run({ who, zone, sub: JSON.stringify({ endpoint: who, keys: {} }) });
	device('dad');
	device('mom');
	device('sam');
	const add = async (p: object) => {
		const res = await call('POST', '/api/tasks', { title: 'Bins', days, alert: '19:00', ...p });
		// Set long before the day in these tests.
		db.prepare("UPDATE tasks SET alert_set = '2026-11-01T00:00:00Z' WHERE alert IS NOT NULL").run();
		return res;
	};
	const send = async (now: Date) => {
		sent = [];
		await sendDue(db, pusher, now);
		return sent.sort();
	};
	const tick = (id: string, who: string, day = DAY) => call('PUT', `/api/tasks/${id}/done/${who}/${day}`);
	return { db, call, add, send, tick, alerts, device };
}

describe('alerts on tasks', () => {
	it("goes to whoever's it is, at its time, once a day", async () => {
		const { add, send, alerts } = setup();
		const t = (await add({ memberId: 'dad' })).body;
		expect(t.alert).toBe('19:00');
		expect(await send(at(18, 59))).toEqual([]);
		expect(await send(at(19))).toEqual(['dad']);
		expect(alerts[0]).toMatchObject({ title: '⏰ Bins', body: 'Daily task', url: '/#tasks', tag: `task:${t.id}` });
		expect(await send(at(19, 1))).toEqual([]);
		expect(await send(at(19, 0, 5))).toEqual(['dad']);
	});

	it("goes to every grown-up for a kid's and the household's, never a kid's device", async () => {
		const { add, send, alerts } = setup();
		await add({ memberId: 'sam' });
		expect(await send(at(19))).toEqual(['dad', 'mom']);
		expect(alerts[0].body).toBe('Sam');
		await add({ memberId: null, household: true, alert: '20:00' });
		expect(await send(at(20))).toEqual(['dad', 'mom']);
	});

	it("for everyone's, goes to grown-ups with a list who haven't done theirs", async () => {
		const { add, call, send, tick } = setup();
		const t = (await add({ memberId: null })).body;
		expect(await send(at(19))).toEqual([]);
		await call('PUT', '/api/task-lists/dad');
		await call('PUT', '/api/task-lists/mom');
		await tick(t.id, 'mom');
		await tick(t.id, 'sam');
		expect(await send(at(19))).toEqual(['dad']);
	});

	it("isn't sent once it's done: by them, or (the household's) by anyone", async () => {
		const { add, send, tick } = setup();
		const own = (await add({ memberId: 'dad' })).body;
		await tick(own.id, 'dad');
		const bins = (await add({ memberId: null, household: true })).body;
		await tick(bins.id, 'mom');
		expect(await send(at(19))).toEqual([]);
		// Daily: back tomorrow.
		expect(await send(at(19, 0, 5))).toEqual(['dad', 'dad', 'mom']);
		const call = (await add({ memberId: 'dad', once: true, dueBy: '2026-12-06', title: 'Call' })).body;
		await tick(call.id, 'dad', DAY);
		await tick(own.id, 'dad', '2026-12-06');
		await tick(bins.id, 'mom', '2026-12-06');
		expect(await send(at(19, 0, 6))).toEqual([]);
	});

	it("goes off on a one-time task's due day only, and on a repeating one's days", async () => {
		const { add, send, alerts } = setup();
		await add({ memberId: 'dad', once: true, dueBy: DAY, alert: '10:00' });
		await add({ memberId: 'mom', days: [1], alert: '10:00' });
		expect(await send(at(10, 0, 3))).toEqual([]);
		expect(await send(at(10))).toEqual(['dad']);
		expect(alerts[0].body).toBe('Reminder');
		expect(await send(at(10, 0, 7))).toEqual(['mom']);
	});

	it("is dropped when it's late: an hour for a repeating one, 12 for a one-time one, over midnight too", async () => {
		const { add, send } = setup();
		await add({ memberId: 'dad', alert: '23:30', days: [5] });
		expect(await send(at(0, 30, 5))).toEqual([]);
		expect(await send(at(0, 29, 5))).toEqual(['dad']);
		await add({ memberId: 'mom', alert: '20:00', once: true, dueBy: DAY });
		expect(await send(at(8, 0, 5))).toEqual([]);
		expect(await send(at(7, 59, 5))).toEqual(['mom']);
	});

	it('follows each phone’s clock', async () => {
		const { db, add, send } = setup();
		db.prepare("UPDATE push_devices SET time_zone = 'Pacific/Honolulu' WHERE id = 'mom'").run();
		await add({ memberId: 'sam' });
		expect(await send(at(19))).toEqual(['dad']);
		// Two hours behind.
		expect(await send(at(21))).toEqual(['mom']);
	});

	it("goes again at a new time, but not for a time already past when it's set, nor for another change", async () => {
		const { db, add, call, send } = setup();
		const t = (await add({ memberId: 'dad' })).body;
		expect(await send(at(19))).toEqual(['dad']);
		const set = (now: Date) => db.prepare('UPDATE tasks SET alert_set = ?').run(now.toISOString());
		await call('PATCH', `/api/tasks/${t.id}`, { alert: '20:00' });
		set(at(19, 5));
		expect(await send(at(20))).toEqual(['dad']);
		await call('PATCH', `/api/tasks/${t.id}`, { alert: '19:30' });
		set(at(20, 5));
		expect(await send(at(20, 6))).toEqual([]);
		const before = db.prepare('SELECT alert_set FROM tasks').get();
		await call('PATCH', `/api/tasks/${t.id}`, { title: 'Bins out' });
		expect(db.prepare('SELECT alert_set FROM tasks').get()).toEqual(before);
	});

	it('needs a real time, a day when one-time, and no goal; an older app’s edit keeps it', async () => {
		const { add, call } = setup();
		expect((await add({ memberId: 'dad', alert: '25:00' })).status).toBe(400);
		expect((await add({ memberId: 'dad', once: true })).status).toBe(400);
		expect((await add({ memberId: 'sam', category: 'bonus', points: 1 })).body.alert).toBeNull();
		const t = (await add({ memberId: 'dad', once: true, dueBy: DAY })).body;
		expect((await call('PATCH', `/api/tasks/${t.id}`, { title: 'X', dueBy: DAY })).body.alert).toBe('19:00');
		expect((await call('PATCH', `/api/tasks/${t.id}`, { dueBy: null, once: true })).status).toBe(400);
		expect((await call('PATCH', `/api/tasks/${t.id}`, { dueBy: null, once: true, alert: null })).body).toMatchObject({
			alert: null,
			keep: true,
		});
	});
});
