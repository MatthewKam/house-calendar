import { afterEach, describe, expect, it } from 'vitest';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';
import { keepWallRepeats } from './wallRepeats.ts';
import { alertsDue } from './eventAlerts.ts';
import { specialDaysOn, specialRemindersAround } from './specialReminders.ts';
import { dayIn } from '../shared/days.ts';

const zone = 'America/Los_Angeles';
const weekly = { freq: 'weekly', every: 1, until: '2026-11-17', timeZone: zone };
/** Tuesdays at 5:30 PM; the clocks go back on Nov 1. */
const practice = (over: object = {}) => ({
	title: 'Practice',
	memberIds: [] as string[],
	allDay: false,
	start: '2026-10-21T00:30:00.000Z',
	end: '2026-10-21T01:30:00.000Z',
	repeat: weekly,
	...over,
});
const STARTS = ['2026-10-21T00:30', '2026-10-28T00:30', '2026-11-04T01:30', '2026-11-11T01:30', '2026-11-18T01:30'];

const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => {
	for (const a of apps.splice(0)) await a.close();
});

async function wall() {
	const db = openDb(':memory:');
	const app = buildApp(db);
	apps.push(app);
	await app.ready();
	db.prepare(`INSERT INTO members (id, name, color) VALUES ('m1', 'Ana', '#336699')`).run();
	const call = (method: 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, payload?: object) =>
		app.inject({ method, url: `/api/events${url}`, ...(payload ? { payload } : {}) });
	const add = async (over: object = {}) => {
		const res = await call('POST', '', practice(over));
		expect(res.statusCode).toBe(201);
		return res.json();
	};
	const list = async (from = '2026-09-01', to = '2027-12-31') =>
		(
			await app.inject(`/api/events?from=${from}T00:00:00.000Z&to=${to}T00:00:00.000Z&fromDay=${from}&toDay=${to}`)
		).json() as {
			id: string;
			title: string;
			start: string;
			end: string;
			memberIds: string[];
			repeats: boolean;
			notes: string | null;
			location: string | null;
			planKey: string;
			special: boolean;
			photoUrl: string | null;
			allDay: boolean;
			repeat: { freq: string; until?: string; timeZone: string } | null;
		}[];
	const starts = async () => (await list()).map((e) => e.start.slice(0, 16)).sort();
	return { db, app, call, add, list, starts };
}

describe('repeating events on this wall only', () => {
	it('has every day, at the same time either side of the clocks changing', async () => {
		const { add, list, starts } = await wall();
		const made = await add({ memberIds: ['m1'], location: 'Gym', notes: 'Bring water' });
		expect(made).toMatchObject({ calendarId: 'local', repeats: true, syncState: 'synced' });
		expect(made.start.slice(0, 16)).toBe(STARTS[0]);
		expect(await starts()).toEqual(STARTS);
		const all = await list();
		expect(new Set(all.map((e) => e.planKey)).size).toBe(1);
		for (const e of all)
			expect(e).toMatchObject({ memberIds: ['m1'], location: 'Gym', notes: 'Bring water', repeats: true });
	});

	it('repeats all day, and skips months without the day', async () => {
		const { add, starts } = await wall();
		await add({
			allDay: true,
			start: '2026-10-31',
			end: '2026-11-01',
			repeat: { freq: 'monthly', every: 1, until: '2027-03-31', timeZone: zone },
		});
		expect(await starts()).toEqual(['2026-10-31', '2026-12-31', '2027-01-31', '2027-03-31']);
	});

	it('refuses a rule that makes no sense, adding nothing', async () => {
		const { call, list } = await wall();
		const bad = await call('POST', '', practice({ repeat: { ...weekly, days: [5] } }));
		expect(bad.statusCode).toBe(400);
		expect(await list()).toEqual([]);
	});

	it('changes one day only, and who it is for on every day', async () => {
		const { call, add, list, starts } = await wall();
		await add();
		const day = (await list())[1];
		const res = await call('PATCH', `/${day.id}`, {
			title: 'Match',
			start: '2026-10-28T02:00:00.000Z',
			end: '2026-10-28T03:00:00.000Z',
			memberIds: ['m1'],
			scope: 'one',
		});
		expect(res.json()).toMatchObject({ id: day.id, title: 'Match', repeats: true });
		expect(await starts()).toEqual([STARTS[0], '2026-10-28T02:00', ...STARTS.slice(2)]);
		const all = await list();
		expect(all.filter((e) => e.title === 'Match')).toHaveLength(1);
		expect(all.every((e) => e.memberIds[0] === 'm1')).toBe(true);
	});

	it('changes every day: the time on its own clock, and a day changed on its own moves along', async () => {
		const { call, add, list, starts } = await wall();
		await add();
		const days = await list();
		await call('PATCH', `/${days[1].id}`, { start: '2026-10-28T02:00:00.000Z', end: '2026-10-28T03:00:00.000Z' });
		// Opened after the clocks changed: 5:30 to 6:00, half an hour longer.
		const res = await call('PATCH', `/${days[3].id}`, {
			title: 'Soccer',
			notes: 'Shin pads',
			start: '2026-11-11T02:00:00.000Z',
			end: '2026-11-11T03:30:00.000Z',
			scope: 'all',
		});
		expect(res.json().id).toBe(days[3].id);
		expect(await starts()).toEqual([
			'2026-10-21T01:00',
			'2026-10-28T02:30',
			'2026-11-04T02:00',
			'2026-11-11T02:00',
			'2026-11-18T02:00',
		]);
		const all = await list();
		expect(all.map((e) => e.id).sort()).toEqual(days.map((e) => e.id).sort());
		expect(all.every((e) => e.title === 'Soccer' && e.notes === 'Shin pads')).toBe(true);
	});

	it('moves every day to another, with the days of the week and the end; a skipped one stays skipped', async () => {
		const { call, add, list, starts } = await wall();
		await add({ repeat: { ...weekly, days: [2, 4], until: '2026-10-31' } });
		expect(await starts()).toEqual(['2026-10-21T00:30', '2026-10-23T00:30', '2026-10-28T00:30', '2026-10-30T00:30']);
		const days = await list();
		await call('DELETE', `/${days[1].id}`);
		await call('PATCH', `/${days[2].id}`, {
			start: '2026-10-29T00:30:00.000Z',
			end: '2026-10-29T01:30:00.000Z',
			scope: 'all',
		});
		expect(await starts()).toEqual(['2026-10-22T00:30', '2026-10-29T00:30', '2026-10-31T00:30']);
	});

	it('moved to the 31st, is no longer in the months without one', async () => {
		const { call, add, list, starts } = await wall();
		await add({
			allDay: true,
			start: '2026-10-30',
			end: '2026-10-31',
			repeat: { freq: 'monthly', every: 1, until: '2027-01-30', timeZone: zone },
		});
		const [first] = await list();
		await call('PATCH', `/${first.id}`, { start: '2026-10-31', end: '2026-11-01', scope: 'all' });
		expect(await starts()).toEqual(['2026-10-31', '2026-12-31', '2027-01-31']);
	});

	it('becomes all day, and back, for every day', async () => {
		const { call, add, list, starts } = await wall();
		await add();
		const days = await list();
		await call('PATCH', `/${days[2].id}`, { allDay: true, start: '2026-11-03', end: '2026-11-04', scope: 'all' });
		expect(await starts()).toEqual(['2026-10-20', '2026-10-27', '2026-11-03', '2026-11-10', '2026-11-17']);
		await call('PATCH', `/${days[2].id}`, {
			allDay: false,
			start: '2026-11-04T01:30:00.000Z',
			end: '2026-11-04T02:30:00.000Z',
			scope: 'all',
		});
		expect(await starts()).toEqual(STARTS);
	});

	it('skips a day, or deletes every day, with Undo for each', async () => {
		const { call, add, list, starts } = await wall();
		await add();
		const days = await list();
		await call('DELETE', `/${days[1].id}?scope=one`);
		await call('DELETE', `/${days[3].id}?scope=one`);
		expect((await call('POST', `/${days[3].id}/restore`)).statusCode).toBe(200);
		const left = STARTS.filter((_, i) => i !== 1);
		expect(await starts()).toEqual(left);
		await call('DELETE', `/${days[0].id}?scope=all`);
		expect(await starts()).toEqual([]);
		expect((await call('PATCH', `/${days[0].id}`, { title: 'Gone' })).statusCode).toBe(404);
		// The one skipped before doesn't come back with the rest.
		expect((await call('POST', `/${days[0].id}/restore`)).statusCode).toBe(200);
		expect(await starts()).toEqual(left);
		expect((await call('POST', `/${days[0].id}/restore`)).statusCode).toBe(404);
	});

	it('keeps a deleted one a day, then lets go of it and what was kept about it', async () => {
		const { db, call, add } = await wall();
		const made = await add({ special: true, alert: 15, reminders: [{ before: { amount: 1, unit: 'day' } }] });
		await call('PUT', `/${made.id}/checklist`, { items: [{ title: 'Belt' }] });
		await call('DELETE', `/${made.id}?scope=all`);
		const left = () =>
			['events', 'event_repeats', 'event_special', 'event_alerts', 'special_reminders', 'event_checklist'].map(
				(t) => (db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n,
			);
		keepWallRepeats(db);
		expect(left()).toEqual([5, 1, 1, 1, 1, 1]);
		keepWallRepeats(db, new Date(Date.now() + 25 * 3_600_000));
		expect(left()).toEqual([0, 0, 0, 0, 0, 0]);
	});

	it('is gone at once when adding it is undone', async () => {
		const { db, call, add } = await wall();
		const made = await add({ alert: 15 });
		await call('DELETE', `/${made.id}?scope=all&undo=1`);
		for (const t of ['events', 'event_repeats', 'event_alerts'])
			expect(db.prepare(`SELECT * FROM ${t}`).all()).toEqual([]);
	});

	it('adds days as time goes on, as it is now, leaving out those skipped', async () => {
		const { db, call, add, list } = await wall();
		const start = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
		const end = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
		const made = await add({
			allDay: true,
			start,
			end,
			memberIds: ['m1'],
			repeat: { freq: 'daily', every: 1, timeZone: zone },
		});
		const first = await list('2026-01-01', '2035-01-01');
		expect(first.length).toBeGreaterThan(390);
		await call('DELETE', `/${first[5].id}`);
		await call('PATCH', `/${made.id}`, { title: 'Vitamins', scope: 'all' });
		keepWallRepeats(db);
		expect(await list('2026-01-01', '2035-01-01')).toHaveLength(first.length - 1);
		keepWallRepeats(db, new Date(Date.now() + 100 * 86_400_000));
		const later = await list('2026-01-01', '2035-01-01');
		expect(later.length).toBeGreaterThan(first.length + 90);
		expect(new Set(later.map((e) => e.start)).size).toBe(later.length);
		expect(later.some((e) => e.start === first[5].start)).toBe(false);
		expect(later.every((e) => e.title === 'Vitamins' && e.memberIds[0] === 'm1')).toBe(true);
	});

	it('has its alert, reminder and special day every day but a skipped one', async () => {
		const { db, call, add, list } = await wall();
		await add({ special: true, alert: 15, reminders: [{ before: { amount: 1, unit: 'day' } }] });
		const days = await list();
		expect(days.every((e) => e.special)).toBe(true);
		const due = (start: string) => alertsDue(db, null, zone, new Date(Date.parse(start) - 15 * 60_000)).length;
		const toDay = dayIn(zone);
		const special = (day: string) => specialDaysOn(db, day, day, toDay).filter((d) => d.name === 'Practice').length;
		const remind = (day: string) => specialRemindersAround(db, day, toDay).filter((r) => r.remindOn === day).length;
		expect([due(days[1].start), due(days[2].start)]).toEqual([1, 1]);
		expect([special('2026-10-27'), remind('2026-10-26')]).toEqual([1, 1]);
		await call('DELETE', `/${days[1].id}`);
		expect([due(days[1].start), due(days[2].start)]).toEqual([0, 1]);
		expect([special('2026-10-27'), remind('2026-10-26')]).toEqual([0, 0]);
		expect(remind('2026-11-02')).toBe(1);
	});

	it('keeps a flyer for all of it, until it is taken off', async () => {
		const { db, call, add, list } = await wall();
		db.prepare(`INSERT INTO photos (id, width, height, flyer) VALUES ('p1', 1, 1, 1)`).run();
		const made = await add({ photoId: 'p1' });
		expect((await list()).every((e) => e.photoUrl)).toBe(true);
		await call('PATCH', `/${made.id}`, { title: 'Match', scope: 'one' });
		expect((await list()).every((e) => e.photoUrl)).toBe(true);
		await call('PATCH', `/${made.id}`, { photoId: null, scope: 'one' });
		expect((await list()).some((e) => e.photoUrl)).toBe(false);
	});
});

describe('changing how one repeats', () => {
	it('changes from the day opened on: earlier days stay, later ones keep their own changes and skips', async () => {
		const { call, add, list, starts } = await wall();
		await add({ memberIds: ['m1'] });
		const days = await list();
		await call('PATCH', `/${days[0].id}`, { title: 'Try-out' });
		await call('PATCH', `/${days[3].id}`, { title: 'Match' });
		await call('DELETE', `/${days[4].id}`);
		const res = await call('PATCH', `/${days[1].id}`, {
			repeat: { ...weekly, days: [2, 4], until: '2026-11-19' },
			location: 'Gym',
		});
		expect(res.json()).toMatchObject({ id: days[1].id, repeat: { days: [2, 4] } });
		// Tuesdays and Thursdays from Oct 27, but the skipped Nov 17.
		expect(await starts()).toEqual([
			'2026-10-21T00:30',
			'2026-10-28T00:30',
			'2026-10-30T00:30',
			'2026-11-04T01:30',
			'2026-11-06T01:30',
			'2026-11-11T01:30',
			'2026-11-13T01:30',
			'2026-11-20T01:30',
		]);
		const all = await list();
		expect(all[0]).toMatchObject({ title: 'Try-out', location: null });
		expect(all.find((e) => e.id === days[3].id)).toMatchObject({ title: 'Match', location: 'Gym' });
		expect(new Set(all.map((e) => e.planKey)).size).toBe(1);
		expect(all.every((e) => e.memberIds[0] === 'm1')).toBe(true);
	});

	it('then changed for every day, leaves the times of the days before alone but not their words', async () => {
		const { call, add, list, starts } = await wall();
		await add();
		const days = await list();
		await call('PATCH', `/${days[3].id}`, { repeat: { ...weekly, every: 2, until: '2026-12-01' } });
		expect(await starts()).toEqual([...STARTS.slice(0, 4), '2026-11-25T01:30']);
		await call('PATCH', `/${days[3].id}`, {
			title: 'Soccer',
			start: '2026-11-11T02:00:00.000Z',
			end: '2026-11-11T03:00:00.000Z',
			scope: 'all',
		});
		expect(await starts()).toEqual([...STARTS.slice(0, 3), '2026-11-11T02:00', '2026-11-25T02:00']);
		expect((await list()).every((e) => e.title === 'Soccer')).toBe(true);
	});

	it('never again: stops after the day opened; on the first, an ordinary event that keeps its things', async () => {
		const { db, call, add, list, starts } = await wall();
		db.prepare(`INSERT INTO photos (id, width, height, flyer) VALUES ('p1', 1, 1, 1)`).run();
		const made = await add({ memberIds: ['m1'], photoId: 'p1', special: true, alert: 15 });
		const days = await list();
		const res = await call('PATCH', `/${days[2].id}`, { repeat: null, scope: 'all' });
		expect(res.json()).toMatchObject({ repeats: true, repeat: { until: '2026-11-03' } });
		expect(await starts()).toEqual(STARTS.slice(0, 3));
		const one = (await call('PATCH', `/${made.id}`, { repeat: null })).json();
		expect(one).toMatchObject({ id: made.id, repeats: false, repeat: null, memberIds: ['m1'], special: true });
		expect(one.photoUrl).toContain('p1');
		expect(one.planKey).toBe(made.planKey);
		expect(db.prepare('SELECT * FROM event_repeats').all()).toEqual([]);
		// Repeating again, and off again, and gone: its things with it.
		const again = (await call('PATCH', `/${made.id}`, { repeat: weekly })).json();
		expect(again).toMatchObject({ repeats: true, special: true, planKey: made.planKey });
		expect(await starts()).toEqual(STARTS);
		await call('PATCH', `/${made.id}`, { repeat: null, photoId: null });
		expect((await list()).map((e) => e.photoUrl)).toEqual([null]);
		await call('DELETE', `/${made.id}`);
		expect(db.prepare('SELECT * FROM event_alerts').all()).toEqual([]);
		expect(await starts()).toEqual([]);
	});

	it('makes an ordinary event repeat, keeping its id, alert and who it is for', async () => {
		const { db, call, add, list, starts } = await wall();
		const made = await add({ repeat: undefined, memberIds: ['m1'], alert: 15 });
		expect(made).toMatchObject({ repeats: false, repeat: null });
		const res = await call('PATCH', `/${made.id}`, { title: 'Class', repeat: weekly });
		expect(res.json()).toMatchObject({ id: made.id, repeats: true, planKey: made.planKey, title: 'Class' });
		expect(await starts()).toEqual(STARTS);
		expect((await list()).every((e) => e.memberIds[0] === 'm1' && e.title === 'Class')).toBe(true);
		expect(alertsDue(db, null, zone, new Date(Date.parse(STARTS[3] + ':00Z') - 15 * 60_000))).toHaveLength(1);
	});

	it('moves the day and how it repeats in one go, and on from a day moved on its own', async () => {
		const { call, add, list, starts } = await wall();
		await add();
		const days = await list();
		// The third, opened and put two days earlier, over nothing else.
		await call('PATCH', `/${days[2].id}`, {
			start: '2026-11-02T01:30:00.000Z',
			end: '2026-11-02T02:30:00.000Z',
			repeat: { ...weekly, until: '2026-11-16' },
		});
		// Sunday Nov 1, 5:30 PM, after the clocks changed.
		const now = [...STARTS.slice(0, 2), '2026-11-02T01:30', '2026-11-09T01:30', '2026-11-16T01:30'];
		expect(await starts()).toEqual(now);
	});

	it('goes on for good from then, as the old rule no longer would', async () => {
		const { db, call, add, list } = await wall();
		const made = await add();
		await call('PATCH', `/${made.id}`, { repeat: { freq: 'weekly', every: 1, timeZone: zone } });
		expect((await list('2026-01-01', '2035-01-01')).length).toBeGreaterThan(50);
		keepWallRepeats(db, new Date(Date.now() + 100 * 86_400_000));
		const all = await list('2026-01-01', '2035-01-01');
		expect(all.length).toBeGreaterThan(64);
		expect(new Set(all.map((e) => e.start)).size).toBe(all.length);
	});

	it('refuses what cannot be, changing nothing', async () => {
		const { call, add, starts } = await wall();
		const made = await add();
		const bad = async (repeat: object) => (await call('PATCH', `/${made.id}`, { title: 'No', repeat })).statusCode;
		expect(await bad({ ...weekly, days: [4] })).toBe(400);
		expect(await bad({ ...weekly, until: '2026-10-01' })).toBe(400);
		expect(await starts()).toEqual(STARTS);
	});
});
