import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { badgesFor } from './badges.ts';
import { sendBadges, sendDue, type Alert, type Pusher } from './push.ts';
import { household } from './testing.ts';

const ZONE = 'America/Los_Angeles';
// Saturday 10 October 2026, 10 AM in Los Angeles.
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-10T17:00:00Z') }));
afterEach(() => void vi.useRealTimers());

function setup() {
	const sent: { alert: Alert }[] = [];
	const badges: number[] = [];
	const pusher: Pusher = {
		publicKey: 'k',
		send: async () => {},
		apple: {
			send: async (_device, alert) => void sent.push({ alert }),
			wake: async () => {},
			badge: async (_device, count) => void badges.push(count),
		},
	};
	const { db, call } = household([{ id: 'alex', name: 'Alex' }], { push: pusher });
	const counts = (who: string | null = null) => badgesFor(db, who, ZONE);
	const list = async () => (await call('POST', '/api/lists', { title: 'To do' })).body[0].id as string;
	const item = async (listId: string, title: string, due: string | null) =>
		(await call('POST', `/api/lists/${listId}/items`, { title, due })).body[0].items.find(
			(i: { title: string }) => i.title === title,
		).id as string;
	return { db, call, pusher, sent, badges, counts, list, item };
}

describe('badges', () => {
	it('counts list reminders that have come due until they are ticked', async () => {
		const { call, counts, list, item } = setup();
		const id = await list();
		const milk = await item(id, 'Milk', '2026-10-10T16:00:00.000Z');
		await item(id, 'Later', '2026-10-10T20:00:00.000Z');
		await item(id, 'Whenever', null);
		// A day with no time comes due at 8 AM.
		await item(id, 'Today', '2026-10-10');
		await item(id, 'Tomorrow', '2026-10-11');
		expect(counts()).toMatchObject({ lists: 2, total: 2 });
		await call('PATCH', `/api/lists/items/${milk}`, { done: true });
		expect(counts()).toMatchObject({ lists: 1, total: 1 });
		vi.setSystemTime(new Date('2026-10-10T20:00:00Z'));
		expect(counts().lists).toBe(2);
	});

	it("counts tasks past their alert until they're done; a repeating one's for today only", async () => {
		const { db, call, counts } = setup();
		const task = (
			await call('POST', '/api/tasks', { title: 'Bins', days: [0, 1, 2, 3, 4, 5, 6], alert: '09:00', memberId: 'alex' })
		).body;
		db.prepare("UPDATE tasks SET alert_set = '2026-10-01T00:00:00Z'").run();
		expect(counts('alex').tasks).toBe(1);
		await call('PUT', `/api/tasks/${task.id}/done/alex/2026-10-10`);
		expect(counts('alex').tasks).toBe(0);
		// The next morning, before 9: nothing yet (yesterday's done or not).
		vi.setSystemTime(new Date('2026-10-11T15:00:00Z'));
		expect(counts('alex').tasks).toBe(0);
		vi.setSystemTime(new Date('2026-10-11T16:30:00Z'));
		expect(counts('alex').tasks).toBe(1);
	});

	it('counts a one-time task from its day on until done', async () => {
		const { db, call, counts } = setup();
		const task = (
			await call('POST', '/api/tasks', {
				title: 'Call school',
				days: [0, 1, 2, 3, 4, 5, 6],
				once: true,
				dueBy: '2026-10-09',
				alert: '09:00',
				memberId: 'alex',
			})
		).body;
		db.prepare("UPDATE tasks SET alert_set = '2026-10-01T00:00:00Z'").run();
		expect(counts('alex').tasks).toBe(1);
		await call('PUT', `/api/tasks/${task.id}/done/alex/2026-10-10`);
		expect(counts('alex').tasks).toBe(0);
	});

	it('counts an event once its alert goes off, until it is seen or over', async () => {
		const { call, counts } = setup();
		const ev = (
			await call('POST', '/api/events', {
				title: 'Recital',
				allDay: false,
				start: '2026-10-10T18:00:00.000Z',
				end: '2026-10-10T19:00:00.000Z',
				memberIds: [],
				alert: 120,
			})
		).body;
		expect(counts()).toMatchObject({ events: [ev.id], total: 1 });
		expect((await call('POST', '/api/badges/seen', { eventIds: [ev.id] })).status).toBe(204);
		expect(counts()).toMatchObject({ events: [], total: 0 });
		// A later alert on it counts again.
		await call('PUT', `/api/events/${ev.id}/alert`, { minutes: 15, was: null });
		vi.setSystemTime(new Date('2026-10-10T17:46:00Z'));
		expect(counts().events).toEqual([ev.id]);
		// Over: gone.
		vi.setSystemTime(new Date('2026-10-10T19:00:00Z'));
		expect(counts().events).toEqual([]);
	});

	it('gives the counts over the API', async () => {
		const { call, list, item } = setup();
		await item(await list(), 'Milk', '2026-10-10T16:00:00.000Z');
		const res = await call('GET', `/api/badges?timeZone=${encodeURIComponent(ZONE)}`);
		expect(res.body).toEqual({ lists: 1, tasks: 0, events: [], total: 1 });
	});

	it("sends the iPhone's number with each alert, and on its own only when it changes", async () => {
		const { db, call, pusher, sent, badges, list, item } = setup();
		await call('POST', '/api/push', { apple: { token: 'ab'.repeat(32), sandbox: false }, timeZone: ZONE });
		db.prepare("UPDATE push_devices SET created_at = '2026-10-01T00:00:00Z'").run();
		const id = await list();
		await item(id, 'Milk', '2026-10-10T17:00:00.000Z');
		const eggs = await item(id, 'Eggs', '2026-10-10T17:00:00.000Z');
		await sendDue(db, pusher, new Date());
		expect(sent.map((s) => s.alert.badge)).toEqual([2, 2]);
		// Already sent with the alerts: nothing more.
		await sendBadges(db, pusher);
		expect(badges).toEqual([]);
		await call('PATCH', `/api/lists/items/${eggs}`, { done: true });
		await sendBadges(db, pusher);
		await sendBadges(db, pusher);
		expect(badges).toEqual([1]);
	});
});
