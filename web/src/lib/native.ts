import { Capacitor, registerPlugin } from '@capacitor/core';
import { KeychainAccess, SecureStorage } from '@aparajita/capacitor-secure-storage';
import { Browser } from '@capacitor/browser';
import { PushNotifications } from '@capacitor/push-notifications';
import { StatusBar, Style } from '@capacitor/status-bar';
import type {
	AuthenticationResponseJSON,
	PublicKeyCredentialCreationOptionsJSON,
	PublicKeyCredentialRequestOptionsJSON,
	RegistrationResponseJSON,
} from '@simplewebauthn/browser';
import { failed, synced, syncing } from './remindersStatus';
import { ZONE_HEADER } from '../../../shared/limits.ts';

// The phone app (Capacitor): the same pages, shipped inside the app, calling sprig-family.com. It's
// another origin, so instead of the cookie it keeps its session token in the iPhone's Keychain and sends
// it with each call; pictures, videos and sounds (shown by address) carry a media key instead
// (server/hosted/session.ts). On the web, all of this does nothing.

export const isApp = Capacitor.isNativePlatform();

/** Where the app's calls go: sprig-family.com, or VITE_APP_SERVER (a Mac's address while developing). */
export const SERVER = isApp ? import.meta.env.VITE_APP_SERVER || 'https://sprig-family.com' : '';
/**
 * The site's own pages (privacy, support) by their full address: in the app (and on a computer running the
 * app while developing) a short /privacy would open the app itself, which doesn't have them.
 */
export const SITE_PAGE = (path: '/privacy' | '/support', hash = '') => `https://sprig-family.com${path}${hash}`;

const KEY = 'session';
let session: { token: string; media: string } | null = null;
/** The kept session couldn't be read (not missing: the Keychain said no). */
let unreadable = false;

/**
 * Kept in the Keychain readable once the phone's been unlocked since it last started, not only while it's
 * unlocked: iOS starts Sprig in the background (a silent alert, a calendar sync), often with the phone
 * locked, and a sign-in it couldn't read there looked signed out, so the next time it was opened it asked
 * to sign in again (sign-ins kept before were re-saved this way as Sprig next started).
 */
const keep = (value: NonNullable<typeof session>) =>
	SecureStorage.set(KEY, value, false, false, KeychainAccess.afterFirstUnlock);

/** Reads the kept session before the app starts (it's asked for synchronously from then on). */
export async function loadSession() {
	if (!isApp) return;
	try {
		session = (await SecureStorage.get(KEY)) as typeof session;
		unreadable = false;
		if (session) void keep(session).catch(() => {});
	} catch {
		session = null;
		unreadable = true;
	}
}

/** The kept sign-in is there but couldn't be read yet (Sprig started with the phone locked): not signed out. */
export const sessionUnreadable = () => unreadable;

/**
 * Started without the kept sign-in readable: read it again each time Sprig comes into view, and once it
 * can be, start again signed in (rather than leave the sign-in screen it would otherwise have shown).
 */
export function retrySessionInView() {
	if (!unreadable) return;
	const again = async () => {
		if (document.visibilityState !== 'visible') return;
		await loadSession();
		if (unreadable) return;
		document.removeEventListener('visibilitychange', again);
		if (session) location.reload();
	};
	document.addEventListener('visibilitychange', again);
	void again();
}

/** A sign-in's reply: the new token and media key, when it gave them (the server only does for the app). */
export function keepSession(res: { headers: { get(name: string): string | null } } | XMLHttpRequest) {
	const get = (name: string) => ('getResponseHeader' in res ? res.getResponseHeader(name) : res.headers.get(name));
	const token = get('x-session-token');
	const media = get('x-media-key');
	if (!isApp || !token || !media) return;
	session = { token, media };
	unreadable = false;
	void keep(session).catch(() => {});
}

/** Signed out, or the account deleted: the token is no use any more, and the phone stops sending calendars. */
export function forgetSession() {
	if (!isApp || !session) return;
	session = null;
	void SecureStorage.remove(KEY).catch(() => {});
	void PhoneCalendars.stop().catch(() => {});
	void PhoneReminders.stop().catch(() => {});
}

/** The headers that say who's calling (the token in the app; on the web the cookie does it) and its time zone. */
export const authHeaders = (): Record<string, string> => ({
	...(session ? { authorization: `Bearer ${session.token}` } : {}),
	// Where it is, so a daily limit is the family's own day (server/localDay.ts).
	[ZONE_HEADER]: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

/** A picture's, video's or sound's address from the server, as the app can open it. */
export function mediaUrl(url: string): string;
export function mediaUrl(url: string | null): string | null;
export function mediaUrl(url: string | null) {
	if (!url || !isApp || !url.startsWith('/api/')) return url;
	return `${SERVER}${url}${url.includes('?') ? '&' : '?'}media=${encodeURIComponent(session?.media ?? '')}`;
}

// Sign in with Apple through the iPhone's own sheet (ios/App/App/SignInWithApple.swift): the web pop-up
// doesn't work inside an app. Closing the sheet rejects with code 'canceled'.
const SignInWithApple = registerPlugin<{ signIn(): Promise<{ idToken: string; name: string }> }>('SignInWithApple');
export const appleSignIn = () => SignInWithApple.signIn();

// Passkeys through the iPhone's own sheet (ios/App/App/Passkeys.swift), as the browser's way doesn't work on the
// app's pages. Closing the sheet rejects with code 'canceled'; 'exists' is one saved on this device already.
const Passkeys = registerPlugin<{
	save(o: { options: PublicKeyCredentialCreationOptionsJSON }): Promise<RegistrationResponseJSON>;
	signIn(o: { options: PublicKeyCredentialRequestOptionsJSON }): Promise<AuthenticationResponseJSON>;
}>('Passkeys');
/** This app has them (one built before this doesn't). */
export const appPasskeys = () => isApp && Capacitor.isPluginAvailable('Passkeys');
export const appPasskeySave = (options: PublicKeyCredentialCreationOptionsJSON) => Passkeys.save({ options });
export const appPasskeySignIn = (options: PublicKeyCredentialRequestOptionsJSON) => Passkeys.signIn({ options });

/** Opens a web page over the app in a Safari sheet, with a Done button. */
export const openInSheet = (url: string) => Browser.open({ url });

/** Closes the Safari sheet (when what it was for is done). */
export const closeSheet = () => Browser.close();

/** When the sheet's Done is tapped. Returns how to stop listening. */
export function onSheetClosed(then: () => void) {
	const listening = Browser.addListener('browserFinished', then);
	return () => void listening.then((l) => l.remove());
}

/** In the app, links that open a new tab (a recipe's page, say) open in a Safari sheet instead. */
export function linksInSheet() {
	if (!isApp) return;
	document.addEventListener('click', (e) => {
		const a = (e.target as Element | null)?.closest?.('a[target="_blank"]');
		if (!(a instanceof HTMLAnchorElement) || !/^https?:/.test(a.href)) return;
		e.preventDefault();
		void openInSheet(a.href);
	});
}

/** The clock and battery over the page: dark on a light page, light on a dark one (Sprig's own pick). */
export function statusBarFor(mode: 'light' | 'dark') {
	if (isApp) void StatusBar.setStyle({ style: mode === 'dark' ? Style.Dark : Style.Light }).catch(() => {});
}

// Alerts in the app: Apple's own (server/apns.ts), as web alerts can't work inside an app. Apple gives the
// app a device token once it's allowed; whether it's a build run from Xcode (Apple's sandbox) comes from
// the app itself (ios/App/App/Alerts.swift).
const AppAlerts = registerPlugin<{ environment(): Promise<{ sandbox: boolean }> }>('AppAlerts');

/** Whether the iPhone lets Sprig show alerts: yes, no (changed in its Settings), or not asked yet. */
export async function appAlertsAllowed(): Promise<'granted' | 'denied' | 'prompt'> {
	const { receive } = await PushNotifications.checkPermissions();
	return receive === 'granted' ? 'granted' : receive === 'denied' ? 'denied' : 'prompt';
}

/** Asks the iPhone (the first time, its "Allow notifications?"); then 'granted' or not. */
export async function askAppAlerts() {
	const { receive } = await PushNotifications.requestPermissions();
	return receive;
}

/** This phone's address with Apple, once alerts are allowed. */
export async function appleDevice(): Promise<{ token: string; sandbox: boolean }> {
	const token = new Promise<string>((resolve, reject) => {
		const done = Promise.all([
			PushNotifications.addListener('registration', (t) => {
				void done.then((ls) => ls.forEach((l) => void l.remove()));
				resolve(t.value);
			}),
			PushNotifications.addListener('registrationError', (e) => {
				void done.then((ls) => ls.forEach((l) => void l.remove()));
				reject(new Error(e.error || "Apple didn't give this phone an alert address"));
			}),
		]);
		void done.then(() => PushNotifications.register());
	});
	const [value, { sandbox }] = await Promise.all([token, AppAlerts.environment()]);
	return { token: value, sandbox };
}

/** A tapped alert opens what it's about (its page, as the server's `url` says: '/#lists'). */
export function openTappedAlerts() {
	if (!isApp) return;
	void PushNotifications.addListener('pushNotificationActionPerformed', ({ notification }) => {
		const url = (notification.data as { url?: unknown } | undefined)?.url;
		if (typeof url === 'string' && url.startsWith('/#')) location.hash = url.slice(1);
	});
}

// The phone's own calendars, shared without a password (ios/App/App/PhoneCalendars.swift, which sends them
// itself: when Sprig opens, and in the background when iOS allows).
export interface PhoneCalendarChoice {
	id: string;
	name: string;
	/** The account it's in: "iCloud", "Gmail". */
	account: string;
	/** The phone's default calendar for new events. */
	primary: boolean;
}
const PhoneCalendars = registerPlugin<{
	access(): Promise<{ access: 'granted' | 'denied' | 'prompt' }>;
	requestAccess(): Promise<{ granted: boolean }>;
	calendars(): Promise<{ calendars: PhoneCalendarChoice[] }>;
	share(o: {
		server: string;
		phone: string;
		name: string;
		token: string;
		calendarIds: string[];
	}): Promise<{ events: number }>;
	shared(): Promise<{ phone?: string; calendarIds?: string[] }>;
	syncNow(o: { token?: string }): Promise<{ events: number }>;
	stop(): Promise<void>;
}>('PhoneCalendars');

/** Whether Sprig may read this phone's calendars: yes, no (changed in its Settings), or not asked yet. */
export const phoneCalendarAccess = async () => (await PhoneCalendars.access()).access;
/** Asks (the first time, the iPhone's "Allow access to your calendars?"); true when allowed. */
export const askPhoneCalendars = async () => (await PhoneCalendars.requestAccess()).granted;
/** The phone's calendars, to pick which to share. */
export const phoneCalendarList = async () => (await PhoneCalendars.calendars()).calendars;
/** What this phone shares now: its id with Sprig and the calendars picked, or null. */
export async function phoneCalendarsShared() {
	const s = await PhoneCalendars.shared();
	return s.phone ? { phone: s.phone, calendarIds: s.calendarIds ?? [] } : null;
}

/** Starts (or changes) sharing these calendars from this phone, and sends them now; how many events went. */
export async function sharePhoneCalendars(calendarIds: string[], name: string) {
	const phone = (await phoneCalendarsShared())?.phone ?? crypto.randomUUID();
	const { events } = await PhoneCalendars.share({
		server: SERVER,
		phone,
		name,
		token: session?.token ?? '',
		calendarIds,
	});
	return { phone, events };
}

/** Sends the shared calendars again (Sprig opened); nothing when none are shared. */
export async function syncPhoneCalendars() {
	if (!isApp || !(await phoneCalendarsShared())) return;
	await PhoneCalendars.syncNow({ token: session?.token });
}

/** Stops sharing from this phone. */
export const stopPhoneCalendars = () => PhoneCalendars.stop();

// Sprig lists linked to lists in the phone's Reminders (ios/App/App/PhoneReminders.swift, which sends them
// itself, as with the calendars).
export interface RemindersChoice {
	id: string;
	name: string;
	/** The account it's in: "iCloud". */
	account: string;
}
const PhoneReminders = registerPlugin<{
	requestAccess(): Promise<{ granted: boolean }>;
	lists(): Promise<{ lists: RemindersChoice[] }>;
	makeList(o: { name: string }): Promise<{ id: string; name: string }>;
	linked(): Promise<{ phone?: string; links?: Record<string, string> }>;
	link(o: { server: string; phone: string; token: string; listId: string; calendarId: string }): Promise<void>;
	unlink(o: { listId: string }): Promise<void>;
	addListener(
		event: 'syncing' | 'synced' | 'failed',
		then: (e: { lists: string[]; why: string }) => void,
	): Promise<{ remove(): Promise<void> }>;
	syncNow(o: { token?: string }): Promise<void>;
	stop(): Promise<void>;
}>('PhoneReminders');

/** Asks (the first time, the iPhone's "Allow access to your reminders?"); true when allowed. */
export const askReminders = async () => (await PhoneReminders.requestAccess()).granted;
/** The phone's Reminders lists, to pick which to link. */
export const remindersLists = async () => (await PhoneReminders.lists()).lists;
/** Makes a list in Reminders. */
export const makeRemindersList = async (name: string): Promise<RemindersChoice> => ({
	...(await PhoneReminders.makeList({ name })),
	account: '',
});
/** What this phone is called with Sprig for its Reminders: kept once something's linked. */
export const remindersHere = async () => (await PhoneReminders.linked()).phone ?? crypto.randomUUID();
/** Starts syncing a list the server has linked, and sends it now. */
export const linkReminders = (phone: string, listId: string, calendarId: string) =>
	PhoneReminders.link({ server: SERVER, phone, token: session?.token ?? '', listId, calendarId });
/** Stops syncing one on this phone; nothing on the web. */
export const unlinkReminders = async (listId: string) => {
	if (isApp) await PhoneReminders.unlink({ listId });
};
/** Follows each sync, whatever started it (remindersStatus.ts); `then` after one, so what came shows. */
export function followReminders(then: () => void) {
	if (!isApp) return;
	const on = (event: 'syncing' | 'synced' | 'failed', heard: (e: { lists: string[]; why: string }) => void) =>
		void PhoneReminders.addListener(event, heard).catch(() => {});
	on('syncing', (e) => syncing(e.lists));
	on('synced', (e) => {
		synced(e.lists);
		then();
	});
	on('failed', (e) => {
		failed(e.lists, e.why);
		then();
	});
}

/** Sends the linked lists and takes Sprig's changes (Sprig opened); nothing when none are linked. */
export async function syncPhoneReminders() {
	if (!isApp) return;
	const { links } = await PhoneReminders.linked();
	if (links && Object.keys(links).length) await PhoneReminders.syncNow({ token: session?.token });
}

// Where the phone is, roughly, for the weather (ios/App/App/Here.swift): the iPhone asks as Sprig, not as the
// page's "localhost".
const HerePlugin = registerPlugin<{ find(): Promise<{ lat: number; lon: number }> }>('Here');
export const appFindsHere = () => isApp && Capacitor.isPluginAvailable('Here');
export const phoneHere = () => HerePlugin.find();

// The number on the app's icon (Badge.swift): the grown-up's reminders waiting for them (lib/badges.ts).
const BadgePlugin = registerPlugin<{ set(o: { count: number }): Promise<void> }>('Badge');
export const setAppBadge = (count: number) =>
	isApp && Capacitor.isPluginAvailable('Badge') ? BadgePlugin.set({ count }) : Promise.resolve();

// Keeping the screen on in the app (ios/App/App/KeepAwake.swift), which knows the battery and Low Power
// Mode (useWakeLock.ts). An app built before this, and the website, keep the browser's way.
export type AppWakeStatus = 'on' | 'off' | 'low-battery' | 'low-power';
const KeepAwake = registerPlugin<{
	set(o: { on: boolean }): Promise<{ status: AppWakeStatus }>;
	addListener(event: 'status', heard: (e: { status: AppWakeStatus }) => void): Promise<{ remove(): Promise<void> }>;
}>('KeepAwake');
export const appKeepsAwake = () => isApp && Capacitor.isPluginAvailable('KeepAwake');
/** Keeps the app's screen on, saying how it's going, until the function it returns is called. */
export function keepAppAwake(heard: (status: AppWakeStatus) => void, failed: (why: string) => void) {
	let stopped = false;
	const fail = (err: unknown) => !stopped && failed(err instanceof Error ? err.message : String(err));
	const listening = KeepAwake.addListener('status', (e) => !stopped && heard(e.status));
	listening.catch(fail);
	KeepAwake.set({ on: true }).then((e) => !stopped && heard(e.status), fail);
	return () => {
		stopped = true;
		listening.then((l) => l.remove()).catch(() => {});
		KeepAwake.set({ on: false }).catch(() => {});
	};
}
// The page loaded again (the app itself still running) starts without the hold the last one had.
if (appKeepsAwake()) KeepAwake.set({ on: false }).catch(() => {});

// Cooking timers as real alarms (ios/App/App/Alarms.swift, iOS 26 and later): heard with Sprig closed,
// the phone locked or on silent. And the in-app chime, played by the app so silent mode doesn't mute it.
// An app built before this, and the website, have neither: the server's alert and the page's chime.
export type AlarmStatus = 'on' | 'off' | 'denied' | 'unavailable';
const Alarms = registerPlugin<{
	sync(o: { group: string; alarms: { key: string; at: number; title: string }[] }): Promise<{ status: AlarmStatus }>;
	quiet(o: { group: string }): Promise<void>;
	ring(): Promise<void>;
}>('Alarms');
const appAlarms = () => isApp && Capacitor.isPluginAvailable('Alarms');
/** Whether this device's timers last set as real alarms (so the in-app chime needn't keep ringing too). */
let alarmsOn = false;
export const timersAreAlarms = () => alarmsOn;
/**
 * A recipe's running timers as this phone's alarms: set, moved or taken back to match. Says whether they
 * are (asking the first time); 'unavailable' anywhere but the iPhone app on iOS 26 and later.
 */
export async function syncTimerAlarms(group: string, alarms: { key: string; at: number; title: string }[]) {
	if (!appAlarms()) return 'unavailable' as AlarmStatus;
	const { status } = await Alarms.sync({ group, alarms });
	alarmsOn = status === 'on';
	return status;
}
/** A recipe's ringing alarms hushed (Stop in Sprig). */
export const quietTimerAlarms = (group: string) =>
	appAlarms() ? Alarms.quiet({ group }).catch(() => {}) : Promise.resolve();
/** The chime played by the app, past silent mode; false where it can't be (the page plays its own). */
export async function ringInApp() {
	if (!appAlarms()) return false;
	try {
		await Alarms.ring();
		return true;
	} catch {
		return false;
	}
}

// Straight into one thing from outside the app: pressing and holding Sprig's icon (ios/App/App/HotActions.swift,
// useHotAction.ts). Nothing in an app built before this, or on the website.
const HotActions = registerPlugin<{
	take(): Promise<{ action?: string } | undefined>;
	camera(): Promise<{ jpeg?: string } | undefined>;
	addListener(event: 'picked', heard: () => void): Promise<{ remove(): Promise<void> }>;
}>('HotActions');
const hasHotActions = () => isApp && Capacitor.isPluginAvailable('HotActions');
/** Hears each action picked, from one that started the app on. Returns how to stop listening. */
export function onHotAction(heard: (action: string) => void) {
	if (!hasHotActions()) return () => {};
	let stopped = false;
	const take = () =>
		void HotActions.take().then(
			(r) => r?.action && !stopped && heard(r.action),
			() => {},
		);
	const listening = HotActions.addListener('picked', take);
	// Listening first, so one picked meanwhile isn't missed.
	void listening.then(() => !stopped && take()).catch(() => {});
	return () => {
		stopped = true;
		listening.then((l) => l.remove()).catch(() => {});
	};
}
/** A picture from the app's camera, or null when it's closed. Throws with code 'denied' or 'unavailable'. */
export async function takePicture(): Promise<File | null> {
	const jpeg = (await HotActions.camera())?.jpeg;
	if (!jpeg) return null;
	return new File([Uint8Array.from(atob(jpeg), (c) => c.charCodeAt(0))], 'flyer.jpg', { type: 'image/jpeg' });
}

// Listening with Apple's speech recognition (ios/App/App/Speech.swift, used by lib/speech.ts). Nothing in an
// app built before this, or on the website.
interface SpeechEvents {
	listening: { id: number };
	heard: { id: number; text: string; pause: boolean };
	ended: { id: number; why: string };
}
const Speech = registerPlugin<{
	start(o: { id: number; language: string }): Promise<void>;
	stop(o: { id: number }): Promise<void>;
	cancel(o: { id: number }): Promise<void>;
	addListener<E extends keyof SpeechEvents>(
		event: E,
		heard: (e: SpeechEvents[E]) => void,
	): Promise<{ remove(): Promise<void> }>;
}>('Speech');
export const appHasSpeech = () => isApp && Capacitor.isPluginAvailable('Speech');
export const appSpeech = {
	start: (id: number, language: string) => Speech.start({ id, language }),
	stop: (id: number) => void Speech.stop({ id }).catch(() => {}),
	cancel: (id: number) => void Speech.cancel({ id }).catch(() => {}),
	/** Returns how to stop hearing. */
	hear(on: { [E in keyof SpeechEvents]: (e: SpeechEvents[E]) => void }) {
		const all = [
			Speech.addListener('listening', on.listening),
			Speech.addListener('heard', on.heard),
			Speech.addListener('ended', on.ended),
		];
		return () => all.forEach((l) => void l.then((x) => x.remove()).catch(() => {}));
	},
};

// Premium, through Apple (ios/App/App/Purchases.swift, usePurchases.ts). Nothing in an app built before this, or on
// the website.
export interface StoreProduct {
	id: string;
	/** As Apple says it, in the person's own money: "$2.99". */
	price: string;
}
/** A transaction as Apple signed it: the server checks it, then it's finished (Apple gives it again until then). */
export interface StorePurchase {
	id: string;
	signed: string;
}
const Purchases = registerPlugin<{
	products(o: { ids: readonly string[] }): Promise<{ products: StoreProduct[] }>;
	buy(o: {
		id: string;
		household: string;
	}): Promise<{ status: 'bought' | 'pending' | 'canceled' } & Partial<StorePurchase>>;
	finish(o: { id: string }): Promise<void>;
	unfinished(): Promise<{ purchases: StorePurchase[] }>;
	restore(): Promise<{ purchases: StorePurchase[] }>;
	manage(): Promise<void>;
	addListener(event: 'changed', heard: () => void): Promise<{ remove(): Promise<void> }>;
}>('Purchases');
export const canBuy = () => isApp && Capacitor.isPluginAvailable('Purchases');
export const store = Purchases;
