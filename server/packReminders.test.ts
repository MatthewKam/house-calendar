import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { afterStart, stillAhead } from '../shared/specialReminders.ts';
import { sendDue, type Alert, type Pusher } from './push.ts';
import { household } from './testing.ts';

// Reminders on events: at a time, with the pack list, for another grown-up.

const KEYS = { p256dh: 'p', auth: 'a' };
/** Who's asking, for the calls after. */
let who: string | null;

async function setUp() {
	const sent: [string, Alert][] = [];
	const pusher: Pusher = { publicKey: 'k', send: async (sub, a) => void sent.push([sub.endpoint.slice(-3), a]) };
	const people = ['ann', 'bob', 'kid'].map((id) => ({
		id,
		name: id,
		birthdate: id === 'kid' ? '2022-01-01' : '1990-01-01',
	}));
	const { db, app, call } = household(people, { push: pusher });
	app.addHook('onRequest', async (req) => {
		if (who)
			req.raw.viewer = {
				role: who === 'kid' ? 'kid' : 'guardian',
				memberId: who,
				parent: who !== 'kid',
				guardians: ['ann', 'bob'],
				stillParent() {},
			} as never;
	});
	const as = (id: string | null, method: string, url: string, body?: object) => {
		who = id;
		return call(method, url, body);
	};
	for (const id of ['ann', 'bob'])
		await as(id, 'POST', '/api/push', {
			subscription: { endpoint: `https://push.test/${id}`, keys: KEYS },
			timeZone: 'America/Los_Angeles',
		});
	db.prepare(`UPDATE push_devices SET created_at = '2026-01-01T00:00:00.000Z'`).run();
	// Friday November 20, 5:30 PM in Los Angeles.
	const event = async (more: object = {}) =>
		(
			await as('ann', 'POST', '/api/events', {
				title: 'Jiu jitsu',
				allDay: false,
				start: '2026-11-21T01:30:00.000Z',
				end: '2026-11-21T02:30:00.000Z',
				memberIds: [],
				...more,
			})
		).body as { id: string; planKey: string };
	const list = async (id: string, titles: string[]) =>
		(await as('ann', 'PUT', `/api/events/${id}/checklist`, { items: titles.map((title) => ({ title })) })).body
			.checklist as { id: string }[];
	const remind = (from: string, key: string, more: object = {}) =>
		as(from, 'POST', '/api/special-reminders', {
			key,
			name: 'Jiu jitsu',
			before: { amount: 1, unit: 'day' },
			time: '19:00',
			pack: true,
			...more,
		});
	const send = (at: string) => sendDue(db, pusher, new Date(at));
	return { db, as, event, list, remind, send, sent };
}
/** Thursday, 7 PM in Los Angeles. */
const THURSDAY = '2026-11-20T03:00:30Z';

beforeEach(() => {
	who = null;
	vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-01T18:00:00Z') });
});
afterEach(() => void vi.useRealTimers());

describe('a reminder with the pack list', () => {
	it("comes at its time, on the phone of whoever it's for, once, with what's left", async () => {
		const { as, event, list, remind, send, sent } = await setUp();
		const ev = await event();
		const [belt] = await list(ev.id, ['Belt', 'Gi', 'Snack']);
		expect((await remind('ann', ev.planKey, { forId: 'bob', note: 'Blue bag' })).status).toBe(201);
		await as('ann', 'PUT', `/api/events/${ev.id}/checklist/${belt.id}`, { done: true });
		await send('2026-11-20T02:59:00Z');
		expect(sent).toEqual([]);
		await send(THURSDAY);
		await send('2026-11-20T03:01:30Z');
		expect(sent.map(([to, a]) => [to, a.title, a.body])).toEqual([
			['bob', '☑️ Jiu jitsu', 'Gi, Snack · Blue bag · Tomorrow · Friday, November 20, 5:30 PM'],
		]);
	});

	it("says nothing once it's all in, and is a plain reminder without a list", async () => {
		const { as, event, list, remind, send, sent } = await setUp();
		const packed = await event();
		const [belt] = await list(packed.id, ['Belt']);
		await as('ann', 'PUT', `/api/events/${packed.id}/checklist/${belt.id}`, { done: true });
		await remind('ann', packed.planKey);
		const bare = await event({ title: 'Swim' });
		await remind('ann', bare.planKey);
		await send(THURSDAY);
		expect(sent.map(([to, a]) => [to, a.title])).toEqual([['ann', '📅 Swim is tomorrow']]);
	});

	it('has a saved list that joins by itself, though no one opened the calendar', async () => {
		const { as, event, remind, send, sent } = await setUp();
		await as('ann', 'POST', '/api/pack-lists', { name: 'JJ', words: ['jiu jitsu'], items: [{ title: 'Gi' }] });
		const ev = await event();
		await remind('ann', ev.planKey);
		await send(THURSDAY);
		expect(sent.map(([, a]) => a.body)).toEqual(['Gi · Tomorrow · Friday, November 20, 5:30 PM']);
	});

	it("isn't sent once the event's begun", async () => {
		const { event, list, remind, send, sent } = await setUp();
		const ev = await event();
		await list(ev.id, ['Belt']);
		await remind('ann', ev.planKey, { before: null, time: '17:00' });
		await send('2026-11-21T01:30:00Z');
		expect(sent).toEqual([]);
	});

	it('starts fresh each time it repeats', async () => {
		const { db, as, event, list, remind, send, sent } = await setUp();
		const ev = await event();
		const [belt] = await list(ev.id, ['Belt']);
		db.prepare(`UPDATE events SET series_id = id WHERE id = ?`).run(ev.id);
		db.prepare(
			`INSERT INTO events (id, calendar_id, series_id, title, all_day, start, end)
      VALUES ('next', 'local', ?, 'Jiu jitsu', 0, '2026-11-28T01:30:00.000Z', '2026-11-28T02:30:00.000Z')`,
		).run(ev.id);
		await as('ann', 'PUT', `/api/events/${ev.id}/checklist/${belt.id}`, { done: true });
		await remind('ann', ev.planKey);
		await send(THURSDAY);
		expect(sent).toEqual([]);
		await send('2026-11-27T03:00:30Z');
		expect(sent.map(([, a]) => a.body)).toEqual(['Belt · Tomorrow · Friday, November 27, 5:30 PM']);
	});
});

describe('a new event', () => {
	it('brings its list and its times, saved with it', async () => {
		const { as, event, send, sent } = await setUp();
		await as('ann', 'POST', '/api/pack-lists', { name: 'JJ', words: ['jiu jitsu'], items: [{ title: 'Gi' }] });
		const ev = await event({
			checklist: [{ title: ' Buy a gift ', picture: '🎁' }, { title: '  ' }],
			reminders: [
				{ before: { amount: 2, unit: 'day' }, time: '19:00', pack: true },
				{ before: { amount: 1, unit: 'day' }, time: '19:00', pack: true },
			],
		});
		expect(ev).toMatchObject({ checklist: [{ title: 'Buy a gift', picture: '🎁', done: false }] });
		await send('2026-11-19T03:00:30Z');
		await send(THURSDAY);
		// The list that was made: not the saved one its title calls for.
		expect(sent.map(([, a]) => a.body.split(' · ')[0])).toEqual(['Buy a gift', 'Buy a gift']);
	});
});

describe('a reminder for another grown-up', () => {
	it('shows to both, with who set it, and either takes it off; your own stay yours', async () => {
		const { as, event, remind } = await setUp();
		const ev = await event();
		await remind('ann', ev.planKey, { note: 'Mine' });
		const id = (await remind('ann', ev.planKey, { forId: 'bob' })).body.id as string;
		const bobs = (await as('bob', 'GET', '/api/special-reminders')).body;
		expect(bobs).toMatchObject([{ id, memberId: 'bob', setBy: 'ann', mine: true, time: '19:00', pack: true }]);
		const anns = (await as('ann', 'GET', '/api/special-reminders')).body;
		expect(anns.map((r: { mine: boolean }) => r.mine).sort()).toEqual([false, true]);
		expect((await as('kid', 'GET', '/api/special-reminders')).body).toEqual([]);
		expect((await as('kid', 'DELETE', `/api/special-reminders/${id}`)).status).toBe(404);
		expect((await as('ann', 'DELETE', `/api/special-reminders/${id}`)).status).toBe(204);
		const own = (await as('ann', 'GET', '/api/special-reminders')).body[0].id;
		expect((await as('bob', 'DELETE', `/api/special-reminders/${own}`)).status).toBe(404);
		const again = (await remind('ann', ev.planKey, { forId: 'bob' })).body.id as string;
		expect((await as('bob', 'DELETE', `/api/special-reminders/${again}`)).status).toBe(204);
	});

	it('is for grown-ups, on events, and only ones they see', async () => {
		const { event, remind, as } = await setUp();
		const ev = await event();
		expect((await remind('ann', ev.planKey, { forId: 'kid' })).status).toBe(400);
		expect((await remind('kid', ev.planKey, { forId: 'ann' })).status).toBe(403);
		expect((await remind('ann', 'date:2026-12-12', { forId: 'bob', pack: false })).status).toBe(400);
		expect((await remind('ann', 'date:2026-12-12', { pack: true })).status).toBe(400);
		expect((await remind('ann', ev.planKey, { time: '25:00' })).status).toBe(400);
		expect((await remind('ann', ev.planKey, { before: { amount: 2, unit: 'hour' } })).status).toBe(400);
		const own = await event({ memberIds: ['ann'], visibility: 'private' });
		expect((await remind('ann', own.planKey, { forId: 'bob' })).status).toBe(400);
		expect((await remind('bob', own.planKey, { forId: 'ann' })).status).toBe(400);
		// A new event with one: the same.
		const make = (more: object) =>
			as('ann', 'POST', '/api/events', {
				title: 'x',
				allDay: true,
				start: '2026-12-01',
				end: '2026-12-02',
				reminders: [{ before: null, forId: 'bob', pack: true, time: '07:00' }],
				...more,
			});
		expect((await make({ memberIds: ['ann'], visibility: 'busy' })).status).toBe(400);
		expect((await make({ memberIds: [] })).status).toBe(201);
		expect((await as('bob', 'GET', '/api/special-reminders')).body).toMatchObject([{ setBy: 'ann', time: '07:00' }]);
	});

	it("isn't sent or shown of an event made private since", async () => {
		const { as, event, list, remind, send, sent } = await setUp();
		const ev = await event({ memberIds: ['ann'] });
		await list(ev.id, ['Belt']);
		await remind('ann', ev.planKey, { forId: 'bob' });
		// Bob's own, with the list of an event he can't see any more: not that either.
		await remind('bob', ev.planKey);
		await as('ann', 'PUT', `/api/events/${ev.id}/visibility`, { visibility: 'private' });
		await send(THURSDAY);
		expect(sent).toEqual([]);
	});
});

describe("what's to pack, on Today", () => {
	const ask = async (as: Awaited<ReturnType<typeof setUp>>['as'], id: string, at: string) => {
		vi.setSystemTime(new Date(at));
		return (await as(id, 'GET', '/api/events/to-pack?timeZone=America/Los_Angeles')).body as {
			id: string;
			title: string;
			checklist: { done: boolean }[];
		}[];
	};

	it("is there from the reminder until the event starts, for whoever it's for", async () => {
		const { as, event, list, remind } = await setUp();
		const ev = await event();
		const [belt] = await list(ev.id, ['Belt', 'Gi']);
		await remind('ann', ev.planKey, { forId: 'bob' });
		// Two reminders, one card.
		await remind('bob', ev.planKey, { before: { amount: 2, unit: 'day' } });
		expect(await ask(as, 'bob', '2026-11-19T02:59:00Z')).toEqual([]);
		expect(await ask(as, 'bob', THURSDAY)).toHaveLength(1);
		expect(await ask(as, 'ann', THURSDAY)).toEqual([]);
		expect(await ask(as, 'kid', THURSDAY)).toEqual([]);
		// What's ticked anywhere is ticked here; it carries over to Friday.
		await as('ann', 'PUT', `/api/events/${ev.id}/checklist/${belt.id}`, { done: true });
		expect((await ask(as, 'bob', '2026-11-21T01:29:00Z'))[0].checklist.map((x) => x.done)).toEqual([true, false]);
		expect(await ask(as, 'bob', '2026-11-21T01:30:00Z')).toEqual([]);
	});

	it('is put away until the next reminder, or tomorrow morning, for that person and that date', async () => {
		const { as, event, list, remind } = await setUp();
		const tz = { timeZone: 'America/Los_Angeles' };
		const ev = await event();
		await list(ev.id, ['Belt', 'Gi']);
		await remind('ann', ev.planKey, { before: { amount: 2, unit: 'day' } });
		await remind('ann', ev.planKey);
		await remind('ann', ev.planKey, { forId: 'bob', before: { amount: 2, unit: 'day' } });
		const later = (id: string) => as(id, 'POST', `/api/events/${ev.id}/later`, tz);
		// Not there yet: nothing to put away.
		expect((await later('ann')).status).toBe(409);
		// Wednesday 8 PM: Ann's is back with Thursday's reminder, Bob's (he has no other) Thursday at 8 AM.
		const wednesday = '2026-11-19T04:00:00Z';
		expect(await ask(as, 'ann', wednesday)).toMatchObject([{ later: '2026-11-20T03:00:00.000Z' }]);
		expect((await later('ann')).body).toEqual({ until: '2026-11-20T03:00:00.000Z' });
		expect(await ask(as, 'ann', wednesday)).toEqual([]);
		expect(await ask(as, 'bob', wednesday)).toMatchObject([{ later: '2026-11-19T16:00:00.000Z' }]);
		expect((await later('kid')).status).toBe(403);
		// Undo, and away again.
		expect((await as('ann', 'DELETE', `/api/events/${ev.id}/later`)).status).toBe(204);
		expect(await ask(as, 'ann', wednesday)).toHaveLength(1);
		await later('ann');
		expect(await ask(as, 'ann', '2026-11-20T02:59:00Z')).toEqual([]);
		expect(await ask(as, 'ann', THURSDAY)).toHaveLength(1);
		// Friday morning, the event that evening: there's no later.
		expect(await ask(as, 'ann', '2026-11-20T18:00:00Z')).toMatchObject([{ later: null }]);
		expect((await later('ann')).status).toBe(409);
	});

	it('keeps an all-day event through its first day, and one far ahead from when its reminder came', async () => {
		const { as, event, list, remind } = await setUp();
		const trip = await event({ title: 'Zoo', allDay: true, start: '2026-11-20', end: '2026-11-22' });
		const far = await event({ title: 'Camp', start: '2027-01-10T18:00:00.000Z', end: '2027-01-10T19:00:00.000Z' });
		for (const e of [trip, far]) await list(e.id, ['Hat']);
		await remind('ann', trip.planKey);
		await remind('ann', far.planKey, { before: { amount: 2, unit: 'month' } });
		expect((await ask(as, 'ann', THURSDAY)).map((e) => e.title)).toEqual(['Zoo', 'Camp']);
		// 11:30 PM on the 20th, then after midnight.
		expect((await ask(as, 'ann', '2026-11-21T07:30:00Z')).map((e) => e.title)).toEqual(['Zoo', 'Camp']);
		expect((await ask(as, 'ann', '2026-11-21T08:30:00Z')).map((e) => e.title)).toEqual(['Camp']);
	});

	it('leaves out events with no list, not seen, deleted, hidden, or with a plain reminder', async () => {
		const { db, as, event, list, remind } = await setUp();
		await remind('ann', (await event()).planKey);
		const plain = await event();
		await list(plain.id, ['Belt']);
		await remind('ann', plain.planKey, { pack: false });
		const seen = await event({ memberIds: ['ann'] });
		await list(seen.id, ['Belt']);
		await remind('ann', seen.planKey, { forId: 'bob' });
		await as('ann', 'PUT', `/api/events/${seen.id}/visibility`, { visibility: 'private' });
		expect(await ask(as, 'ann', THURSDAY)).toEqual([]);
		expect(await ask(as, 'bob', THURSDAY)).toEqual([]);
		await as('ann', 'PUT', `/api/events/${seen.id}/visibility`, { visibility: 'everyone' });
		expect(await ask(as, 'bob', THURSDAY)).toHaveLength(1);
		db.prepare('UPDATE calendars SET hidden = 1').run();
		expect(await ask(as, 'bob', THURSDAY)).toEqual([]);
		db.prepare('UPDATE calendars SET hidden = 0').run();
		db.prepare(`UPDATE events SET sync_state = 'pending_delete'`).run();
		expect(await ask(as, 'bob', THURSDAY)).toEqual([]);
		expect((await as('bob', 'GET', '/api/events/to-pack?timeZone=Nowhere')).status).toBe(400);
	});
});

describe('a time that was picked', () => {
	const on = { day: '2026-10-02', start: new Date(2026, 9, 2, 17, 30).toISOString() };
	const dayBefore = { amount: 1, unit: 'day' as const };
	it('decides whether it is still ahead, and whether it comes too late', () => {
		expect(stillAhead(dayBefore, on, new Date(2026, 9, 1, 15))).toBe(false);
		expect(stillAhead(dayBefore, on, new Date(2026, 9, 1, 15), '19:00')).toBe(true);
		expect(afterStart(null, on, '18:00')).toBe(true);
		expect(afterStart(null, on, '17:00')).toBe(false);
		expect(afterStart(dayBefore, on, '19:00')).toBe(false);
		expect(afterStart(null, { day: on.day }, '23:00')).toBe(false);
	});
});
