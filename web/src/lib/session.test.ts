import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// The app's kept sign-in (lib/native.ts): saved readable after the phone's first unlock, and when the
// Keychain won't give it (Sprig started in the background, the phone locked), read again once in view.

const store = vi.hoisted(() => ({
	get: vi.fn(),
	set: vi.fn(async () => {}),
	remove: vi.fn(async () => {}),
}));
vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'ios' },
	registerPlugin: () => ({
		stop: async () => {},
		set: async () => {},
		take: async () => ({}),
		addListener: async () => ({ remove: async () => {} }),
	}),
}));
vi.mock('@aparajita/capacitor-secure-storage', () => ({
	SecureStorage: store,
	KeychainAccess: { whenUnlocked: 0, afterFirstUnlock: 2 },
}));
vi.mock('@capacitor/browser', () => ({ Browser: {} }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {} }));
vi.mock('@capacitor/status-bar', () => ({ StatusBar: {}, Style: {} }));

const kept = { token: 't1', media: 'm1' };
let visible: 'visible' | 'hidden';
const listeners = new Set<() => void>();
const reload = vi.fn();
beforeEach(() => {
	vi.resetModules();
	visible = 'visible';
	listeners.clear();
	vi.stubGlobal('document', {
		get visibilityState() {
			return visible;
		},
		addEventListener: (_: string, f: () => void) => listeners.add(f),
		removeEventListener: (_: string, f: () => void) => listeners.delete(f),
	});
	vi.stubGlobal('location', { reload });
});
afterEach(() => {
	vi.clearAllMocks();
	vi.unstubAllGlobals();
});
const settle = () => new Promise((r) => setTimeout(r));
const inView = async () => {
	visible = 'visible';
	listeners.forEach((f) => f());
	await settle();
};

it('reads the kept sign-in and saves it again readable after the first unlock', async () => {
	store.get.mockResolvedValue(kept);
	const native = await import('./native');
	await native.loadSession();
	expect(native.authHeaders().authorization).toBe('Bearer t1');
	expect(store.set).toHaveBeenCalledWith('session', kept, false, false, 2);
	native.retrySessionInView();
	expect(listeners.size).toBe(0);
});

it('started with the phone locked: not signed out, and signed in again once opened', async () => {
	store.get.mockRejectedValueOnce(new Error('errSecInteractionNotAllowed'));
	const native = await import('./native');
	visible = 'hidden';
	await native.loadSession();
	expect(native.authHeaders().authorization).toBeUndefined();
	native.retrySessionInView();
	await settle();
	expect(reload).not.toHaveBeenCalled();
	// Still locked the first time it's looked at: tried again the next.
	store.get.mockRejectedValueOnce(new Error('errSecInteractionNotAllowed'));
	await inView();
	expect(reload).not.toHaveBeenCalled();
	store.get.mockResolvedValue(kept);
	await inView();
	expect(reload).toHaveBeenCalledOnce();
	expect(listeners.size).toBe(0);
});

it('nothing kept (never signed in): nothing to try again', async () => {
	store.get.mockResolvedValue(null);
	const native = await import('./native');
	await native.loadSession();
	native.retrySessionInView();
	expect(listeners.size).toBe(0);
	expect(store.set).not.toHaveBeenCalled();
});
