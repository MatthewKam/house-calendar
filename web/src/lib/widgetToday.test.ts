import { describe, expect, it, vi } from 'vitest';

vi.mock('./native', () => ({ isApp: false }));
const { widgetToday, whoFor } = await import('./widgetToday');

const ev = (o: Record<string, unknown>) =>
	({ id: String(Math.random()), calendarId: 'c', memberIds: [], title: 'Thing', allDay: false, ...o }) as never;
const members = [
	{ id: 'tayen', name: 'Tayen Kam', color: '#e5484d', stage: 'preschool' },
	{ id: 'nolan', name: 'Nolan', color: '#3e63dd', stage: 'toddler' },
	{ id: 'matt', name: 'Matt', color: '#30a46c', stage: 'adult' },
] as never[];
const today = new Date(2026, 11, 16);
const at = (h: number, d = 16) => new Date(2026, 11, d, h).toISOString();

describe('widgetToday', () => {
	it("the week's events by day, all-day first, then by time, in the color of who they're for", () => {
		const w = widgetToday(
			{
				events: [
					ev({ title: 'Soccer', start: at(17), end: at(18), memberIds: ['tayen'] }),
					ev({ title: 'Dentist', start: at(9), end: at(10) }),
					ev({ title: 'Trip', allDay: true, start: '2026-12-15', end: '2026-12-18' }),
					ev({ title: 'Party', start: at(11, 17), end: at(13, 17) }),
					ev({ title: 'Later', start: at(11, 22), end: at(12, 22) }),
				],
				members,
			},
			today,
		);
		expect(w.days).toHaveLength(7);
		expect(w.days[6].day).toBe('2026-12-22');
		expect(w.days[0].events.map((e) => e.title)).toEqual(['Trip', 'Dentist', 'Soccer']);
		expect(w.days[0].events[2]).toMatchObject({ color: '#e5484d', who: 'Tayen' });
		expect(w.days[0].events[1].who).toBe('Family');
		expect(w.days[0].events[0]).toMatchObject({ allDay: true, start: today.getTime() });
		expect(w.days[1].events.map((e) => e.title)).toEqual(['Trip', 'Party']);
		expect(w.days[6].events.map((e) => e.title)).toEqual(['Later']);
	});

	it('someone else’s busy time says Busy', () => {
		const t = at(9);
		const w = widgetToday({ events: [ev({ title: '', start: t, end: t })], members }, today);
		expect(w.days[0].events[0].title).toBe('Busy');
	});

	it('names who an event is for', () => {
		expect(whoFor(['tayen', 'nolan'], members)).toBe('Tayen, Nolan');
		expect(whoFor(['tayen', 'nolan', 'matt'], members)).toBe('Tayen +2');
		expect(whoFor([], members)).toBe('Family');
	});

	it("tonight's recipe and the next list reminder today", () => {
		const list = (title: string, items: object[]) => ({ id: title, title, items }) as never;
		const item = (title: string, due: string | null, done = false) => ({ id: title, title, due, done });
		const w = widgetToday(
			{
				events: [],
				members,
				plans: {
					meals: [
						{ id: 'p2', day: '2026-12-16', meal: 'dinner', recipeId: 'r2' },
						{ id: 'p1', day: '2026-12-16', meal: 'lunch', recipeId: 'r1' },
					],
					themes: [],
				} as never,
				recipes: [
					{ id: 'r1', title: 'Soup' },
					{ id: 'r2', title: 'Sheet pan fish tacos' },
				],
				lists: [
					list('Groceries', [
						item('Buy milk', at(16)),
						item('Eggs', null),
						item('Gone', at(8)),
						item('Done', at(17), true),
					]),
					list('Chores', [item('Water plants', '2026-12-16'), item('Tomorrow', '2026-12-17')]),
				],
			},
			today,
			new Date(2026, 11, 16, 12).getTime(),
		);
		expect(w.recipe?.title).toBe('Sheet pan fish tacos');
		expect(w.reminder).toEqual({
			list: 'Groceries',
			title: 'Buy milk',
			at: new Date(2026, 11, 16, 16).getTime(),
			items: 3,
			more: 1,
		});
		expect(w.kids).toEqual([]);
	});
});

describe('widgetToday weather', () => {
	it('now, the high and low, and this hour and the ones after', () => {
		const now = new Date(2026, 11, 16, 14, 20).getTime();
		const hour = (h: number) => new Date(2026, 11, 16, h).toISOString();
		const w = widgetToday(
			{
				events: [],
				members,
				weather: {
					temp: 61.4,
					high: 64.6,
					low: 48,
					code: 2,
					isDay: true,
					rainChance: 10,
					sunrise: hour(7),
					sunset: hour(17),
					source: 'apple',
					hours: [12, 13, 14, 15, 16, 17, 18, 19, 20].map((h) => ({
						time: hour(h),
						temp: 60,
						feels: 60,
						rain: 0,
						code: 0,
					})),
				} as never,
			},
			today,
			now,
		).weather;
		expect(w).toMatchObject({ temp: 61, high: 65, low: 48, label: 'Partly cloudy', apple: true });
		expect(w?.hours.map((h) => new Date(h.time).getHours())).toEqual([14, 15, 16, 17, 18, 19, 20]);
		expect(w?.hours.map((h) => h.icon)).toEqual(['☀️', '☀️', '☀️', '🌙', '🌙', '🌙', '🌙']);
	});
	it('none before it has loaded', () => {
		expect(widgetToday({ events: [], members }, today).weather).toBeNull();
	});
});
