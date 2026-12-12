import { describe, expect, it } from 'vitest';
import { flyerTask, flyerType, namePrefix, switchFlyer, withPrefix, type FlyerType } from './flyerType';

const people = { kids: ['mia', 'leo'], owners: ['alex', 'sam', 'home'], household: 'home', me: 'sam' };
const event = { kind: 'event' as const, type: 'task' as const, list: '', who: ['alex', 'mia'] };
const to = (c: Parameters<typeof switchFlyer>[0], t: FlyerType, p = people) => ({ ...c, ...switchFlyer(c, t, p) });

describe('switchFlyer', () => {
	it('an event to a list item: To do, for one person', () => {
		expect(to(event, 'item')).toMatchObject({ kind: 'item', list: 'To do', who: ['alex'] });
	});

	it('to a task: the first person it was for, a kid task when that is a kid', () => {
		expect(to(event, 'task')).toMatchObject({ kind: 'todo', type: 'task', who: ['alex'] });
		expect(to({ ...event, who: ['mia'] }, 'task')).toMatchObject({ kind: 'task', who: ['mia'] });
	});

	it("to a task for no one: whoever's signed in, or asks", () => {
		expect(to({ ...event, who: [] }, 'task')).toMatchObject({ kind: 'todo', who: ['sam'] });
		expect(to({ ...event, who: [] }, 'task', { ...people, me: undefined as never })).toMatchObject({ who: [] });
	});

	it('there and back, an event is for everyone it was', () => {
		expect(to(to(to(event, 'item'), 'task'), 'event')).toMatchObject({ kind: 'event', who: ['alex', 'mia'] });
	});

	it("keeps a list's name, and never makes the household an event's or a list item's person", () => {
		const item = { ...event, kind: 'item' as const, list: 'Groceries', who: [] };
		expect(to(to(item, 'event'), 'item').list).toBe('Groceries');
		const ours = { ...event, kind: 'todo' as const, who: ['home'] };
		expect(to(ours, 'event').who).toEqual([]);
		expect(to(ours, 'item').who).toEqual([]);
	});

	it('changes nothing for the type it is', () => {
		expect(switchFlyer(event, 'event', people)).toEqual({});
		expect(flyerType({ kind: 'todo' })).toBe('task');
		expect(switchFlyer({ ...event, kind: 'task' }, 'task', people)).toEqual({});
	});
});

it('a task follows who it is for', () => {
	expect(flyerTask(['leo'], people.kids).kind).toBe('task');
	expect(flyerTask(['home'], people.kids).kind).toBe('todo');
	expect(flyerTask([], people.kids).kind).toBe('todo');
});

describe('namePrefix', () => {
	it('names the people picked, then a dash', () => {
		expect(namePrefix([])).toBe('');
		expect(namePrefix(['Tayen'])).toBe('Tayen - ');
		expect(namePrefix(['Tayen', 'Kai'])).toBe('Tayen & Kai - ');
		expect(namePrefix(['Tayen', 'Kai', 'Mia'])).toBe('Tayen, Kai & Mia - ');
	});
});

describe('withPrefix', () => {
	it('puts it in front once', () => {
		expect(withPrefix('Soccer practice', 'Tayen - ')).toBe('Tayen - Soccer practice');
		expect(withPrefix('Tayen - Soccer practice', 'Tayen - ')).toBe('Tayen - Soccer practice');
		expect(withPrefix('Soccer practice', '  ')).toBe('Soccer practice');
	});
});
