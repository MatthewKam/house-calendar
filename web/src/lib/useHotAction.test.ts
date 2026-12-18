import { describe, expect, it, vi } from 'vitest';

vi.mock('./native', () => ({ onHotAction: () => () => {} }));
import { hotStep, type HotAction, type HotState } from './useHotAction';
import plist from '../../../ios/App/App/Info.plist?raw';
import intents from '../../../ios/App/App/HotActionIntents.swift?raw';
import controls from '../../../ios/App/Controls/Controls.swift?raw';
import widget from '../../../ios/App/Controls/HomeWidget.swift?raw';
import project from '../../../ios/App/App.xcodeproj/project.pbxproj?raw';

const ok: HotState = { ready: true, kid: false, parent: true, captureOn: true, busy: false };
const all: HotAction[] = ['say', 'snap', 'task', 'list'];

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
	it("the iPad widget's Add event and Add recipe: a grown-up's, asking for the PIN on a locked device", () => {
		for (const a of ['event', 'recipe'] as const) {
			expect(hotStep(a, ok)).toEqual({ do: 'run' });
			expect(hotStep(a, { ...ok, parent: false })).toEqual({ do: 'unlock' });
			expect(hotStep(a, { ...ok, captureOn: false })).toEqual({ do: 'run' });
			expect(hotStep(a, { ...ok, kid: true })).toEqual({ do: 'drop' });
		}
	});
	it('never replace a sheet that is open', () => {
		for (const a of all) expect(hotStep(a, { ...ok, busy: true }).do).toBe('say');
	});
	it("carry on in their own sheet when it is the one open, but never on a kid's screen", () => {
		const same = { ...ok, busy: true, same: true };
		for (const a of all) expect(hotStep(a, same)).toEqual({ do: 'again' });
		for (const a of all) expect(hotStep(a, { ...same, kid: true })).toEqual({ do: 'drop' });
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
	it('match the Control Center buttons, each running its own action', () => {
		expect([...intents.matchAll(/HotActions\.pick\("(\w+)"\)/g)].map((m) => m[1])).toEqual(all);
		expect([...controls.matchAll(/kind: "com\.sprigfamily\.app\.control\.(\w+)"/g)].map((m) => m[1])).toEqual(all);
		const runs = [...controls.matchAll(/action: (\w+)\(\)/g)].map((m) => m[1]);
		expect(runs).toEqual([...intents.matchAll(/struct (\w+): AppIntent/g)].map((m) => m[1]));
	});
	it('match the Home Screen widget', () => {
		expect([...widget.matchAll(/Action\(name: "(\w+)"/g)].map((m) => m[1])).toEqual(all);
	});
	// App Store Connect wants the app and what's inside it to be the same version.
	it('are the same version as the app', () => {
		const versions = [...project.matchAll(/MARKETING_VERSION = ([^;]+);/g)].map((m) => m[1]);
		expect(versions).toHaveLength(4);
		expect(new Set(versions).size).toBe(1);
	});
});
