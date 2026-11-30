import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A browser with a wake lock and a battery, as each test needs; the hidden video does nothing.
let page: EventTarget & { visibilityState: string };
let battery: EventTarget & { level: number; charging: boolean };
let request: ReturnType<typeof vi.fn>;
let held = 0;

// The app's plugin, when a test is in the app.
const app = vi.hoisted(() => ({ on: false, tell: (_: string) => {}, stop: vi.fn() }));
vi.mock('./native', () => ({
	appKeepsAwake: () => app.on,
	keepAppAwake: (heard: (s: string) => void) => {
		app.tell = heard;
		return app.stop;
	},
}));

function newLock() {
	held++;
	return Object.assign(new EventTarget(), {
		released: false,
		async release(this: { released: boolean }) {
			if (!this.released) held--;
			this.released = true;
		},
	});
}
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	vi.resetModules();
	held = 0;
	app.on = false;
	app.stop.mockClear();
	page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
	battery = Object.assign(new EventTarget(), { level: 1, charging: false });
	request = vi.fn(async () => newLock());
	vi.stubGlobal('document', page);
	vi.stubGlobal('window', { isSecureContext: true });
	vi.stubGlobal('navigator', {
		userAgent: 'Chrome',
		maxTouchPoints: 0,
		wakeLock: { request },
		getBattery: async () => battery,
	});
});
afterEach(() => vi.unstubAllGlobals());

const hold = async () => {
	const letGo = (await import('./useWakeLock')).holdAwake();
	await settle();
	return letGo;
};

describe('keeping the screen on', () => {
	it('stays on until the last one lets go', async () => {
		const wall = await hold();
		const recipe = await hold();
		expect(held).toBe(1);
		recipe();
		recipe();
		expect(held).toBe(1);
		wall();
		expect(held).toBe(0);
	});

	it('lets go at 20%, and takes it back when charging', async () => {
		await hold();
		battery.level = 0.2;
		battery.dispatchEvent(new Event('levelchange'));
		await settle();
		expect(held).toBe(0);
		battery.charging = true;
		battery.dispatchEvent(new Event('chargingchange'));
		await settle();
		expect(held).toBe(1);
	});

	it('takes it back when the page is shown again', async () => {
		await hold();
		page.visibilityState = 'hidden';
		page.dispatchEvent(new Event('visibilitychange'));
		await settle();
		expect(held).toBe(0);
		page.visibilityState = 'visible';
		page.dispatchEvent(new Event('visibilitychange'));
		await settle();
		expect(held).toBe(1);
	});

	it("leaves it to the app's plugin in the app, with no video", async () => {
		app.on = true;
		const letGo = await hold();
		// Would throw (there's no createElement here) if the video were started.
		app.tell('on');
		app.tell('low-power');
		expect(request).not.toHaveBeenCalled();
		letGo();
		expect(app.stop).toHaveBeenCalledOnce();
	});

	it('gives back a lock that arrives after it was let go', async () => {
		let arrive = () => {};
		request.mockImplementation(() => new Promise((r) => (arrive = () => r(newLock()))));
		const letGo = await hold();
		letGo();
		arrive();
		await settle();
		expect(held).toBe(0);
	});
});
