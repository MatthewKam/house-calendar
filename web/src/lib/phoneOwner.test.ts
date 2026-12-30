import { beforeEach, expect, it, vi } from 'vitest';

// Whose the phone's shared calendars are (lib/phoneOwner.ts): stopped only for someone else signed in, never
// for a start that looks signed out (Sprig started in the background with the phone locked).

const mocks = vi.hoisted(() => ({
	status: vi.fn(),
	phones: vi.fn(async () => [] as { id: string; memberId: string }[]),
	stop: vi.fn(async () => {}),
}));
vi.mock('./api', () => ({ api: { authStatus: mocks.status, phones: mocks.phones } }));
vi.mock('./native', () => ({
	isApp: true,
	phoneCalendarsShared: async () => ({ phone: 'p1' }),
	stopPhoneCalendars: mocks.stop,
}));
import { phoneShareHere } from './phoneOwner';

const kept = new Map<string, string>();
beforeEach(() => {
	vi.clearAllMocks();
	kept.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => kept.get(k) ?? null,
		setItem: (k: string, v: string) => void kept.set(k, v),
		removeItem: (k: string) => void kept.delete(k),
	});
});
const me = (household: string, memberId: string) => ({ signedIn: true, household: { id: household }, memberId });

it('looks signed out: shares nothing now, but keeps sharing', async () => {
	kept.set('sprig.phoneCalendars.for', 'h1:alex');
	mocks.status.mockResolvedValue({ signedIn: false });
	expect(await phoneShareHere()).toBeNull();
	expect(mocks.stop).not.toHaveBeenCalled();
	expect(kept.get('sprig.phoneCalendars.for')).toBe('h1:alex');
});

it("shares for the person it's noted for", async () => {
	kept.set('sprig.phoneCalendars.for', 'h1:alex');
	mocks.status.mockResolvedValue(me('h1', 'alex'));
	expect(await phoneShareHere()).toEqual({ phone: 'p1' });
});

it('stops for someone else, or another household', async () => {
	kept.set('sprig.phoneCalendars.for', 'h1:alex');
	mocks.status.mockResolvedValue(me('h2', 'alex'));
	expect(await phoneShareHere()).toBeNull();
	expect(mocks.stop).toHaveBeenCalledOnce();
	expect(kept.has('sprig.phoneCalendars.for')).toBe(false);
});
