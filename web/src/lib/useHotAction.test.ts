import { describe, expect, it, vi } from 'vitest';

vi.mock('./native', () => ({ onHotAction: () => () => {} }));
import { hotStep, type HotAction, type HotState } from './useHotAction';
import plist from '../../../ios/App/App/Info.plist?raw';

const ok: HotState = { ready: true, kid: false, parent: true, captureOn: true, busy: false };
const all: HotAction[] = ['say', 'snap', 'task', 'groceries'];

describe('hot actions', () => {
	it('run for a grown-up', () => {
		for (const a of all) expect(hotStep(a, ok)).toEqual({ do: 'run' });
	});
	it('wait until everything has loaded', () => {
		for (const a of all) expect(hotStep(a, { ...ok, ready: false, kid: true })).toEqual({ do: 'wait' });
	});
	it("do nothing on a kid's screen", () => {
		for (const a of all) expect(hotStep(a, { ...ok, kid: true })).toEqual({ do: 'drop' });
	});
	it('ask for the PIN on a locked device, but for the list, which anyone adds to', () => {
		const locked = { ...ok, parent: false };
		expect(all.map((a) => hotStep(a, locked).do)).toEqual(['unlock', 'unlock', 'unlock', 'run']);
	});
	it('never replace a sheet that is open', () => {
		for (const a of all) expect(hotStep(a, { ...ok, busy: true }).do).toBe('say');
	});
	it('say so when Claude is off', () => {
		expect(all.map((a) => hotStep(a, { ...ok, captureOn: false }).do)).toEqual(['say', 'say', 'run', 'run']);
	});
	it('only the two that ask Claude wait for it, or say they need internet', () => {
		expect(all.map((a) => hotStep(a, { ...ok, captureOn: 'loading' }).do)).toEqual(['wait', 'wait', 'run', 'run']);
		expect(all.map((a) => hotStep(a, { ...ok, captureOn: 'offline' }).do)).toEqual(['say', 'say', 'run', 'run']);
	});
	it("match the names in the app's Info.plist", () => {
		const types = [...plist.matchAll(/ItemType<\/key>\s*<string>com\.sprigfamily\.app\.(\w+)</g)].map((m) => m[1]);
		expect(types).toEqual(all);
	});
});
