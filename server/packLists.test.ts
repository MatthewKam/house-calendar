import { describe, expect, it } from 'vitest';
import { hasWord, listFor, toWords } from '../shared/packLists.ts';
import { openDb } from './db.ts';
import { copySeries, moveSeries } from './handover.ts';
import { household } from './testing.ts';

const inDays = (n: number, hours = 0) => new Date(Date.now() + n * 86_400_000 + hours * 3_600_000).toISOString();
const items = [
	{ title: 'Cleats', picture: '👟' },
	{ title: 'Water', picture: '💧' },
];

function setUp() {
	const { db, call } = household();
	const event = async (title: string, day = 2) =>
		(await call('POST', '/api/events', { title, allDay: false, start: inDays(day), end: inDays(day, 1) })).body
			.id as string;
	/** Each event's list as the calendar shows it, by the event's id. */
	const lists = async () => {
		const [from, to] = [inDays(-30), inDays(60)];
		const range = `from=${from}&to=${to}&fromDay=${from.slice(0, 10)}&toDay=${to.slice(0, 10)}`;
		const all = (await call('GET', `/api/events?${range}`)).body as { id: string; checklist: { title: string }[] }[];
		return Object.fromEntries(all.map((e) => [e.id, e.checklist.map((x) => x.title)]));
	};
	const soccer = (words = ['soccer']) => call('POST', '/api/pack-lists', { name: 'Soccer', words, items });
	return { db, call, event, lists, soccer };
}

describe('words in a title', () => {
	it('finds whole words, whatever their case', () => {
		expect(hasWord('U6 SOCCER vs. Tigers', 'soccer')).toBe(true);
		expect(hasWord('Swimming', 'swim')).toBe(false);
		expect(hasWord('Swim  meet!', 'swim meet')).toBe(true);
		expect(hasWord('École', 'cole')).toBe(false);
		expect(hasWord('Club (A)', '(a)')).toBe(true);
	});
	it('takes the longest, and tidies what was typed', () => {
		const list = (name: string, words: string[]) => ({ id: name, name, words, items: [] });
		const all = [list('Lesson', ['swim']), list('Meet', ['swim meet'])];
		expect(listFor('Swim meet', all)?.name).toBe('Meet');
		expect(listFor('Swim lesson', all)?.name).toBe('Lesson');
		expect(listFor('Dentist', all)).toBeNull();
		expect(toWords(' Soccer, soccer ,, football   practice')).toEqual(['soccer', 'football practice']);
	});
});

describe('saved pack lists', () => {
	it('are saved, replaced by name, changed and deleted', async () => {
		const { call, soccer } = setUp();
		const [made] = (await soccer()).body;
		expect(made).toEqual({ id: expect.any(String), name: 'Soccer', words: ['soccer'], items });
		const again = await call('POST', '/api/pack-lists', { name: ' soccer ', words: [], items: [{ title: 'Ball' }] });
		expect(again.body).toEqual([{ id: made.id, name: 'soccer', words: [], items: [{ title: 'Ball', picture: null }] }]);
		await call('POST', '/api/pack-lists', { name: 'Swim', words: [], items });
		const url = `/api/pack-lists/${made.id}`;
		expect((await call('PUT', url, { name: 'SWIM', words: [] })).status).toBe(409);
		expect((await call('PUT', url, { name: 'Games', words: ['game'] })).body[0].words).toEqual(['game']);
		expect((await call('DELETE', url)).body).toHaveLength(1);
		expect((await call('DELETE', url)).status).toBe(404);
		expect((await call('POST', '/api/pack-lists', { name: ' ', words: [], items })).status).toBe(400);
		expect((await call('POST', '/api/pack-lists', { name: 'X', words: [], items: [] })).status).toBe(400);
	});

	it('join the events coming up with one of their words, and no others', async () => {
		const { event, lists, soccer } = setUp();
		const before = await event('Soccer game');
		const past = await event('Soccer game', -5);
		const other = await event('Dentist');
		await lists();
		await soccer();
		const after = await event('Saturday soccer', 9);
		expect(await lists()).toEqual({
			[before]: ['Cleats', 'Water'],
			[past]: [],
			[other]: [],
			[after]: ['Cleats', 'Water'],
		});
		// Looked at again: still once each.
		expect((await lists())[before]).toEqual(['Cleats', 'Water']);
	});

	it('leave alone a list someone made or took off, and events keep theirs when one changes', async () => {
		const { call, event, lists, soccer } = setUp();
		const own = await event('Soccer game');
		await call('PUT', `/api/events/${own}/checklist`, { items: [{ title: 'Oranges' }] });
		await soccer();
		const off = await event('Soccer game', 3);
		const kept = await event('Soccer game', 4);
		await lists();
		await call('PUT', `/api/events/${off}/checklist`, { items: [] });
		await call('POST', '/api/pack-lists', { name: 'Soccer', words: ['soccer'], items: [{ title: 'Ball' }] });
		expect(await lists()).toEqual({ [own]: ['Oranges'], [off]: [], [kept]: ['Cleats', 'Water'] });
	});

	it("join each of a team calendar's separate games, and a repeating event once", async () => {
		const { db, lists, soccer } = setUp();
		db.prepare(`INSERT INTO calendars (id, provider, remote_id, name) VALUES ('team', 'google', 'r', 'Team')`).run();
		const add = db.prepare(
			`INSERT INTO events (id, calendar_id, title, start, end, remote_id, series_id) VALUES (?, 'team', 'Soccer', ?, ?, ?, ?)`,
		);
		add.run('a', inDays(1), inDays(1, 1), 'x', null);
		add.run('b', inDays(8), inDays(8, 1), 'y', null);
		add.run('r1', inDays(3), inDays(3, 1), 'z#1', 'z');
		add.run('r2', inDays(10), inDays(10, 1), 'z#2', 'z');
		await soccer();
		const on = ['Cleats', 'Water'];
		expect(await lists()).toEqual({ a: on, b: on, r1: on, r2: on });
		expect(db.prepare('SELECT COUNT(*) AS n FROM event_checklist').get()).toEqual({ n: 6 });
	});

	it('go with their event when it goes', async () => {
		const { db, call, event, lists, soccer } = setUp();
		await soccer();
		const id = await event('Soccer');
		await lists();
		await call('DELETE', `/api/events/${id}`);
		for (const t of ['event_checklist', 'event_packed'])
			expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
	});
});

describe("an event's list, moved or copied with its series", () => {
	const twoCalendars = () => {
		const db = openDb(':memory:');
		for (const c of ['x', 'y'])
			db.prepare(`INSERT INTO calendars (id, provider, remote_id, name) VALUES (?, 'icloud', ?, 'Family')`).run(c, c);
		const list = (cal: string, key: string, auto: number, titles: string[]) => {
			db.prepare('INSERT INTO event_packed VALUES (?, ?, ?)').run(cal, key, auto);
			titles.forEach((t, i) =>
				db
					.prepare(
						'INSERT INTO event_checklist (id, calendar_id, series_key, title, sort_order) VALUES (?, ?, ?, ?, ?)',
					)
					.run(`${cal}${key}${i}`, cal, key, t, i),
			);
		};
		const at = (cal: string, key: string) => ({
			titles: db
				.prepare('SELECT title FROM event_checklist WHERE calendar_id = ? AND series_key = ? ORDER BY sort_order')
				.pluck()
				.all(cal, key),
			auto: db.prepare('SELECT auto FROM event_packed WHERE calendar_id = ? AND series_key = ?').pluck().get(cal, key),
		});
		return { db, list, at };
	};

	it('one someone made wins over one added by itself', () => {
		const { db, list, at } = twoCalendars();
		list('x', 'a', 0, ['Oranges', 'Ball']);
		list('y', 'b', 1, ['Cleats']);
		moveSeries(db, 'x', 'y', [['a', 'b']]);
		expect(at('y', 'b')).toEqual({ titles: ['Oranges', 'Ball'], auto: 0 });
	});
	it('one taken off stays off', () => {
		const { db, list, at } = twoCalendars();
		list('x', 'a', 0, []);
		list('y', 'b', 1, ['Cleats']);
		moveSeries(db, 'x', 'y', [['a', 'b']]);
		expect(at('y', 'b')).toEqual({ titles: [], auto: 0 });
	});
	it("one added by itself doesn't replace one someone made", () => {
		const { db, list, at } = twoCalendars();
		list('x', 'a', 1, ['Cleats']);
		list('y', 'b', 0, ['Oranges']);
		moveSeries(db, 'x', 'y', [['a', 'b']]);
		expect(at('y', 'b')).toEqual({ titles: ['Oranges'], auto: 0 });
	});
	it('a series split in two has its list once, even if the new half was given one first', () => {
		const { db, list, at } = twoCalendars();
		list('x', 'a', 0, ['Oranges']);
		list('x', 'c', 1, ['Cleats', 'Water']);
		copySeries(db, 'x', 'a', 'c');
		expect(at('x', 'c')).toEqual({ titles: ['Oranges'], auto: 0 });
	});
	it('a series split in two keeps that it was settled', () => {
		const { db, list, at } = twoCalendars();
		list('x', 'a', 0, []);
		copySeries(db, 'x', 'a', 'c');
		expect(at('x', 'c')).toEqual({ titles: [], auto: 0 });
	});
});
