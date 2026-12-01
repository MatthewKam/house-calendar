import { describe, expect, it } from 'vitest';
import { PAGE_ACTION, quickMenu, type QuickKind } from './quickMenu';

const of = (...kinds: QuickKind[]) => kinds.map((kind) => ({ kind }));
const ALL = of('event', 'list', 'good', 'jar', 'task', 'recipe', 'photo', 'snap', 'say');
const kinds = (actions: QuickKind[] | { kind: QuickKind }[]) =>
	actions.map((a) => (typeof a === 'string' ? a : a.kind));
const menu = (actions: { kind: QuickKind }[], first?: QuickKind) => {
	const { rest, short } = quickMenu(actions, first);
	return { rest: kinds(rest), short: kinds(short) };
};

describe('quickMenu', () => {
	it.each(Object.entries(PAGE_ACTION))('%s: its action last, under Snap and Say it', (_page, first) => {
		const { rest, short } = menu(ALL, first);
		expect(short).toEqual(['snap', 'say', first]);
		expect(rest).toEqual(kinds(ALL).filter((k) => !short.includes(k)));
	});

	it('shows everything, as it was, on a page with no action', () => {
		expect(menu(ALL, PAGE_ACTION.today)).toEqual({ rest: [], short: kinds(ALL) });
	});

	it("shows everything when the page's action isn't allowed here", () => {
		expect(menu(of('list', 'photo'), 'task')).toEqual({ rest: [], short: ['list', 'photo'] });
	});

	it('shows a lone other action instead of More actions', () => {
		expect(menu(of('list', 'photo'), 'list')).toEqual({ rest: [], short: ['photo', 'list'] });
	});

	it('without quick capture, has the action and More actions', () => {
		expect(menu(of('event', 'list', 'task', 'photo'), 'task')).toEqual({
			rest: ['event', 'list', 'photo'],
			short: ['task'],
		});
	});
});
