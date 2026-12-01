import { beforeEach, describe, expect, it, vi } from 'vitest';

const native = vi.hoisted(() => ({
	isApp: true,
	has: true,
	save: vi.fn(async () => ({ id: 'saved' })),
	signIn: vi.fn(async () => ({ id: 'used' })),
}));
const browser = vi.hoisted(() => ({
	startRegistration: vi.fn(async () => ({ id: 'saved on the site' })),
	startAuthentication: vi.fn(async () => ({ id: 'used on the site' })),
}));
const server = vi.hoisted(() => ({
	passkeySaveOptions: vi.fn(async () => ({ challenge: 'save' })),
	passkeySave: vi.fn(async () => ({})),
	passkeySignInOptions: vi.fn(async () => ({ id: 'one', options: { challenge: 'sign in' } })),
	passkeySignIn: vi.fn(async () => ({})),
}));
vi.mock('./native', () => ({
	get isApp() {
		return native.isApp;
	},
	appPasskeys: () => native.isApp && native.has,
	appPasskeySave: native.save,
	appPasskeySignIn: native.signIn,
}));
vi.mock('./api', () => ({ api: server }));
vi.mock('@simplewebauthn/browser', () => ({
	...browser,
	browserSupportsWebAuthn: () => true,
	browserSupportsWebAuthnAutofill: async () => true,
	platformAuthenticatorIsAvailable: async () => true,
}));

import {
	deviceKeepsPasskeys,
	notChosen,
	passkeysWork,
	prepareSave,
	prepareSignIn,
	signInFromAutofill,
} from './passkeys';

beforeEach(() => {
	native.isApp = true;
	native.has = true;
	vi.clearAllMocks();
});

describe('passkeys', () => {
	it("uses the iPhone's own sheet in the app", async () => {
		await (
			await prepareSave()
		)();
		expect(native.save).toHaveBeenCalledWith({ challenge: 'save' });
		expect(server.passkeySave).toHaveBeenCalledWith({ id: 'saved' });
		await (
			await prepareSignIn()
		)();
		expect(native.signIn).toHaveBeenCalledWith({ challenge: 'sign in' });
		expect(server.passkeySignIn).toHaveBeenCalledWith('one', { id: 'used' });
		expect(browser.startRegistration).not.toHaveBeenCalled();
		expect(browser.startAuthentication).not.toHaveBeenCalled();
	});

	it("uses the browser's on the website", async () => {
		native.isApp = false;
		await (
			await prepareSave()
		)();
		await (
			await prepareSignIn()
		)();
		expect(server.passkeySave).toHaveBeenCalledWith({ id: 'saved on the site' });
		expect(server.passkeySignIn).toHaveBeenCalledWith('one', { id: 'used on the site' });
		expect(native.save).not.toHaveBeenCalled();
	});

	it('is off in an app built before it had them, and never offers the email box ones in the app', async () => {
		expect(passkeysWork()).toBe(true);
		expect(await deviceKeepsPasskeys()).toBe(true);
		await expect(signInFromAutofill()).rejects.toThrow('No autofill');
		native.has = false;
		expect(passkeysWork()).toBe(false);
		expect(await deviceKeepsPasskeys()).toBe(false);
	});

	it("says nothing when the iPhone's sheet is closed, but shows what went wrong", () => {
		expect(notChosen(Object.assign(new Error('canceled'), { code: 'canceled' }))).toBe(true);
		expect(notChosen(Object.assign(new Error("That passkey didn't work"), { code: 'failed' }))).toBe(false);
	});
});
