import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({
	has: false,
	on: null as unknown as Record<string, (e: object) => void>,
	start: vi.fn(async () => {}),
	stop: vi.fn(),
	cancel: vi.fn(),
}));
vi.mock('./native', () => ({
	appHasSpeech: () => app.has,
	appSpeech: {
		hear: (on: typeof app.on) => {
			app.on = on;
			return () => {};
		},
		start: app.start,
		stop: app.stop,
		cancel: app.cancel,
	},
}));
import { canListen, endedText, joiner, listen } from './speech';

const said = () => ({ onListening: vi.fn(), onText: vi.fn(), onEnd: vi.fn() });
const doc = new EventTarget() as EventTarget & { visibilityState: string };
beforeEach(() => {
	app.has = false;
	doc.visibilityState = 'visible';
	vi.stubGlobal('document', doc);
	vi.stubGlobal('navigator', { language: 'en-US', onLine: true });
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.clearAllMocks();
});

describe('joining what Apple hears', () => {
	it('keeps what came before a pause when the text starts again', () => {
		const j = joiner();
		expect(j('add milk', false)).toBe('add milk');
		expect(j('Add milk.', true)).toBe('Add milk.');
		expect(j('and', false)).toBe('Add milk. and');
		expect(j('and eggs', true)).toBe('Add milk. and eggs');
		expect(j('call mom', false)).toBe('Add milk. and eggs call mom');
	});
	it("doesn't say it twice when the text carries on", () => {
		const j = joiner();
		j('Add milk', true);
		expect(j('Add milk, and eggs', false)).toBe('Add milk, and eggs');
	});
	it('lets a word be put right while it is being said', () => {
		const j = joiner();
		j('ad', false);
		expect(j('Add', false)).toBe('Add');
	});
	it('keeps it all when the end is empty', () => {
		const j = joiner();
		j('Add milk', true);
		expect(j('', false)).toBe('Add milk');
	});
});

describe("the app's listening", () => {
	beforeEach(() => void (app.has = true));
	it('hears only its own', () => {
		const to = said();
		listen(to);
		const id = (app.start.mock.calls as unknown[][])[0][0] as number;
		app.on.heard({ id: id - 1, text: 'old', pause: false });
		app.on.heard({ id, text: 'milk', pause: false });
		app.on.ended({ id, why: 'stopped' });
		app.on.ended({ id, why: 'stopped' });
		expect(to.onText.mock.calls).toEqual([['milk']]);
		expect(to.onEnd.mock.calls).toEqual([['stopped']]);
	});
	it('says nothing once cancelled', () => {
		const to = said();
		const l = listen(to);
		const id = (app.start.mock.calls as unknown[][])[0][0] as number;
		l.cancel();
		app.on.heard({ id, text: 'milk', pause: false });
		app.on.ended({ id, why: 'stopped' });
		expect(app.cancel).toHaveBeenCalledWith(id);
		expect(to.onText).not.toHaveBeenCalled();
		expect(to.onEnd).not.toHaveBeenCalled();
	});
});

describe("the browser's listening", () => {
	interface Fake {
		abort: () => void;
		onerror: (e: { error: string }) => void;
		onend: () => void;
	}
	let r: Fake;
	beforeEach(() => {
		vi.stubGlobal(
			'webkitSpeechRecognition',
			class {
				start = vi.fn();
				stop = vi.fn();
				abort = vi.fn();
				self = (r = this as unknown as Fake);
			},
		);
	});
	it('is used when the app has none', () => expect(canListen()).toBe(true));
	it('says why it ended', () => {
		for (const [error, why] of [
			['not-allowed', 'denied'],
			['network', 'offline'],
			['no-speech', 'nothing'],
			['bad-grammar', 'unavailable'],
		]) {
			const to = said();
			listen(to);
			r.onerror({ error });
			r.onend();
			expect(to.onEnd.mock.calls).toEqual([[why]]);
		}
	});
	it('lets go of the microphone when the page is hidden', () => {
		const to = said();
		listen(to);
		doc.visibilityState = 'hidden';
		doc.dispatchEvent(new Event('visibilitychange'));
		r.onend();
		expect(r.abort).toHaveBeenCalled();
		expect(to.onEnd.mock.calls).toEqual([['interrupted']]);
	});
});

it('only speaks up when there is something to say', () => {
	expect(endedText('stopped', true, true)).toBeNull();
	expect(endedText('nothing', true, true)).toBeNull();
	expect(endedText('stopped', false, true)).toMatch(/Didn't hear/);
	expect(endedText('denied', false, true)).toMatch(/iPhone's Settings/);
	expect(endedText('denied', false, false)).toMatch(/browser/);
});
