import { afterEach, expect, it, vi } from 'vitest';

const plugin = vi.hoisted(() => ({
	take: vi.fn(),
	camera: vi.fn(),
	addListener: vi.fn(async () => ({ remove: async () => {} })),
	set: vi.fn(async () => ({})),
}));
vi.mock('@capacitor/core', () => ({
	Capacitor: { isNativePlatform: () => true, isPluginAvailable: () => true, getPlatform: () => 'ios' },
	registerPlugin: () => plugin,
}));
vi.mock('@aparajita/capacitor-secure-storage', () => ({ SecureStorage: {} }));
vi.mock('@capacitor/browser', () => ({ Browser: {} }));
vi.mock('@capacitor/push-notifications', () => ({ PushNotifications: {} }));
vi.mock('@capacitor/status-bar', () => ({ StatusBar: {}, Style: {} }));
import { onHotAction, takePicture } from './native';

const settle = () => new Promise((r) => setTimeout(r));
afterEach(() => vi.clearAllMocks());

// An unhandled rejection here fails the run: in the app it's a crash report on every ordinary start.
it.each([undefined, {}])('an ordinary start, with no action picked (%s)', async (answer) => {
	plugin.take.mockResolvedValue(answer);
	const heard = vi.fn();
	onHotAction(heard);
	await settle();
	expect(plugin.take).toHaveBeenCalled();
	expect(heard).not.toHaveBeenCalled();
});

it('hears the action that started the app', async () => {
	plugin.take.mockResolvedValue({ action: 'say' });
	const heard = vi.fn();
	onHotAction(heard);
	await settle();
	expect(heard).toHaveBeenCalledWith('say');
});

it.each([undefined, {}])('the camera closed without a picture (%s)', async (answer) => {
	plugin.camera.mockResolvedValue(answer);
	expect(await takePicture()).toBeNull();
});
