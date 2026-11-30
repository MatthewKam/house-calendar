import { describe, expect, it } from 'vitest';
import type { CaptureContext, CaptureInput, Found } from './capture.ts';
import { bornYearsAgo, household } from './testing.ts';

const item = (f: Partial<Found[number]>): Found[number] => ({
	kind: 'item',
	title: '',
	list: null,
	date: null,
	time: null,
	endDate: null,
	endTime: null,
	people: [],
	location: null,
	notes: null,
	...f,
});

function setup(found: Found | Error | null) {
	const asked: { input: CaptureInput; ctx: CaptureContext }[] = [];
	const { db, call } = household(
		[
			{ id: 'alex', name: 'Alex Kim' },
			{ id: 'sam', name: 'Sam', birthdate: bornYearsAgo(4) },
		],
		found === null
			? {}
			: {
					understand: async (input, ctx) => {
						asked.push({ input, ctx });
						if (found instanceof Error) throw found;
						return found;
					},
				},
	);
	db.prepare(`INSERT INTO lists (id, title) VALUES ('g', 'Groceries')`).run();
	return { call, asked };
}

const tz = 'America/Los_Angeles';

describe('capture', () => {
	it('is off without Claude', async () => {
		const { call } = setup(null);
		expect((await call('GET', '/api/capture')).body).toEqual({ on: false });
		expect((await call('POST', '/api/capture', { text: 'Milk', timeZone: tz })).status).toBe(503);
	});

	it('turns what Claude found into cards: lists, times, people and kids checked', async () => {
		const { call, asked } = setup([
			item({ title: 'Call the dentist', date: '2026-11-13', time: '10:00', people: ['Alex'] }),
			item({ title: 'Milk', list: 'groceries' }),
			item({ title: 'Sunscreen', list: 'Costco' }),
			item({ title: 'Library books', date: '2026-11-14' }),
			item({
				kind: 'event',
				title: 'Swim',
				date: '2026-11-14',
				time: '9:00',
				people: ['sam'],
				location: 'The Y',
				notes: ' Bring a towel ',
			}),
			item({ kind: 'event', title: 'Book fair', date: '2026-11-16', endDate: '2026-11-18' }),
			item({ kind: 'event', title: 'No date' }),
			item({ kind: 'task', title: 'Return library book', date: '2026-11-14', people: ['Sam'] }),
			item({ kind: 'task', title: 'Not a kid', date: '2026-11-14', people: ['Alex'] }),
			item({ title: '   ' }),
		]);
		expect((await call('GET', '/api/capture')).body).toEqual({ on: true });
		const res = await call('POST', '/api/capture', { text: ' Remind me… ', timeZone: tz });
		expect(res.status).toBe(200);
		expect(res.body.proposals).toEqual([
			{ kind: 'item', title: 'Call the dentist', list: 'To do', due: '2026-11-13T18:00:00.000Z', memberId: 'alex' },
			{ kind: 'item', title: 'Milk', list: 'Groceries', due: null, memberId: null },
			{ kind: 'item', title: 'Sunscreen', list: 'Costco', due: null, memberId: null },
			{ kind: 'item', title: 'Library books', list: 'To do', due: '2026-11-14', memberId: null },
			{
				kind: 'event',
				title: 'Swim',
				allDay: false,
				start: '2026-11-14T17:00:00.000Z',
				end: '2026-11-14T18:00:00.000Z',
				memberIds: ['sam'],
				location: 'The Y',
				notes: 'Bring a towel',
			},
			{
				kind: 'event',
				title: 'Book fair',
				allDay: true,
				start: '2026-11-16',
				end: '2026-11-19',
				memberIds: [],
				location: null,
				notes: null,
			},
			{ kind: 'task', title: 'Return library book', memberId: 'sam', day: '2026-11-14' },
		]);
		// What Claude was given: the words, the day, the family and the lists; nothing from the calendar.
		expect(asked[0].input).toEqual({ text: 'Remind me…' });
		expect(asked[0].ctx).toMatchObject({
			timeZone: tz,
			speaker: null,
			lists: ['Groceries'],
			family: [
				{ name: 'Alex Kim', kid: false },
				{ name: 'Sam', kid: true },
			],
		});
		expect(asked[0].ctx.today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	describe('with task lists', () => {
		const say = async (found: Found, text = 'Something', extra: object = { tasks: true }) => {
			const { call, asked } = setup(found);
			const res = await call('POST', '/api/capture', { text, timeZone: tz, ...extra });
			return { cards: res.body.proposals, asked };
		};
		const EVERY = [0, 1, 2, 3, 4, 5, 6];
		const FAR = '2099-11-13';

		it('makes reminders, tasks and daily ones, checked', async () => {
			const { cards, asked } = await say([
				item({ kind: 'reminder', title: 'Call the dentist', date: FAR, time: '9:30', people: ['alex'] }),
				item({ kind: 'reminder', title: 'Return package', date: FAR, people: ['Alex'] }),
				item({ kind: 'reminder', title: 'Call Mom', time: '25:00' }),
				item({ kind: 'reminder', title: 'Book hotel', date: FAR, time: '10:00', household: true }),
				item({ kind: 'todo', title: 'Fix the gate', people: ['Alex'] }),
				item({ kind: 'todo', title: 'Passport', date: FAR, people: ['Alex'] }),
				item({ kind: 'daily', title: 'Bins', days: [1, 1, 9], time: '19:00', household: true }),
				item({ kind: 'daily', title: 'Brush teeth', people: ['Sam'], part: 'evening' }),
			]);
			const todo = { kind: 'todo', days: EVERY, part: null };
			expect(cards).toEqual([
				{ ...todo, type: 'reminder', title: 'Call the dentist', owner: 'alex', day: FAR, time: '09:30' },
				{ ...todo, type: 'reminder', title: 'Return package', owner: 'alex', day: FAR, time: '08:00' },
				{ ...todo, type: 'reminder', title: 'Call Mom', owner: null, day: null, time: null },
				{ ...todo, type: 'reminder', title: 'Book hotel', owner: 'household', day: FAR, time: '10:00' },
				{ ...todo, type: 'task', title: 'Fix the gate', owner: 'alex', day: null, time: null },
				{ ...todo, type: 'task', title: 'Passport', owner: 'alex', day: FAR, time: null },
				{ ...todo, type: 'daily', title: 'Bins', owner: 'household', day: null, time: '19:00', days: [1] },
				{ ...todo, type: 'daily', title: 'Brush teeth', owner: 'sam', day: null, time: null, part: 'evening' },
			]);
			expect(asked[0].input).toEqual({ text: 'Something', tasks: true });
		});

		it("puts a kid's one-time thing on their list, and a reminder about them on a grown-up's", async () => {
			const { cards } = await say([
				item({ kind: 'todo', title: 'Return book', date: FAR, people: ['Sam'] }),
				item({ kind: 'reminder', title: 'Return book', date: FAR, people: ['Sam'] }),
			]);
			expect(cards[0]).toEqual({ kind: 'task', title: 'Return book', memberId: 'sam', day: FAR });
			expect(cards[1]).toMatchObject({ type: 'reminder', title: 'Return book (Sam)', owner: null });
		});

		it('gives a time alone its next one', async () => {
			const { cards } = await say([item({ kind: 'reminder', title: 'Call', time: '00:00' })]);
			// Midnight is always past: tomorrow.
			const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
			expect(cards[0].time).toBe('00:00');
			expect(cards[0].day > today).toBe(true);
		});

		it('is a reminder when they said "remind" and all it found was one thing for To do', async () => {
			const one = (p = {}) => [item({ title: 'Call Mom', list: 'To do', date: FAR, time: '10:00', ...p })];
			const type = async (found: Found, text: string) => {
				const [c] = (await say(found, text)).cards;
				return c.kind === 'todo' ? [c.type, c.owner] : [c.kind];
			};
			expect(await type(one(), 'Please remind me to call Mom')).toEqual(['reminder', null]);
			expect(await type(one(), 'Remind us to call')).toEqual(['reminder', 'household']);
			expect(await type(one(), 'remind Alex to call')).toEqual(['reminder', 'alex']);
			expect(await type(one({ list: null }), 'remind Alex Kim to call')).toEqual(['reminder', 'alex']);
			expect(await type(one(), 'Call Mom')).toEqual(['item']);
			expect(await type(one(), 'remind Alexander to call')).toEqual(['item']);
			expect(await type(one({ list: 'Groceries' }), 'Remind me to get milk')).toEqual(['item']);
			expect(await type([...one(), ...one()], 'Remind me to do both')).toEqual(['item']);
		});

		it("leaves apps from before as they were, and photos, even if it's found", async () => {
			const found = [item({ kind: 'reminder', title: 'Call' }), item({ title: 'Milk' })];
			const old = await say(found, 'Remind me to call', {});
			expect(old.cards.map((c: { kind: string }) => c.kind)).toEqual(['item']);
			expect(old.asked[0].input).toEqual({ text: 'Remind me to call' });
			const { call, asked } = setup([]);
			await call('POST', '/api/capture', {
				image: { mediaType: 'image/jpeg', data: 'aGk=' },
				timeZone: tz,
				tasks: true,
			});
			expect(asked[0].input).not.toHaveProperty('tasks');
		});
	});

	it('reads a photo, and says so kindly when it fails', async () => {
		const { call, asked } = setup([]);
		const image = { mediaType: 'image/jpeg', data: 'aGk=' };
		expect((await call('POST', '/api/capture', { image, timeZone: tz })).body).toEqual({ proposals: [] });
		expect(asked[0].input).toEqual({ image });
		expect((await call('POST', '/api/capture', { timeZone: tz })).status).toBe(400);
		expect((await call('POST', '/api/capture', { text: 'Milk', timeZone: 'Mars/Base' })).status).toBe(400);

		const failing = setup(new Error('overloaded'));
		expect((await failing.call('POST', '/api/capture', { text: 'Milk', timeZone: tz })).status).toBe(502);
		const badKey = setup(Object.assign(new Error('invalid x-api-key'), { status: 401 }));
		expect((await badKey.call('POST', '/api/capture', { text: 'Milk', timeZone: tz })).body.error).toMatch(
			/key isn't working/,
		);
	});
});
