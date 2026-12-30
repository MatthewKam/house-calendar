import { resolve } from 'node:path';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';
import { createSync } from './sync.ts';
import { ICloudSource } from './providers/icloud.ts';
import { googleRoutes } from './travel.ts';
import { googlePlaces } from './places.ts';
import { runShortcut, syncRunner } from './shortcut.ts';
import { macRemindersSync } from './macReminders.ts';
import { fromStored, openAccounts, relativizePaths, type HouseholdRow } from './accounts.ts';
import { householdRegistry } from './households.ts';
import { adoptLegacy, buildServer } from './hosted.ts';
import { oneHop } from './hosted/session.ts';
import { appleVerifier, googleSignInCode, googleVerifier, resendSender, type SendCode } from './identity.ts';
import { googleOAuth } from './providers/google.ts';
import { googleCalendars } from './googleSync.ts';
import { deleteOldHistory } from './retention.ts';
import { crashLog } from './crashes.ts';
import { usageLog } from './usage.ts';
import { aiLog } from './aiLog.ts';
import { plans } from './plans.ts';
import { appleStore, askAfterDue, purchases } from './purchases.ts';
import { askLog } from './claudeLimit.ts';
import { serverHealth } from './health.ts';
import { icloudCalendars } from './icloudSync.ts';
import { calendarApps } from './calendarApps.ts';
import { loadKey, sealer } from './secrets.ts';
import { loadVapid, webPusher } from './push.ts';
import { applePusher } from './apns.ts';
import { appleWeather } from './weatherKit.ts';
import { claudeUnderstand } from './capture.ts';
import { claudeReadRecipe } from './recipes.ts';
import { claudeDishIdeas, claudeSurprise } from './dishIdeas.ts';
import { combineStatus } from './sync.ts';
import { diskOf } from './uploadLimits.ts';
import { phoneWaker } from './phoneWake.ts';
import { clearBackupsHourly, s3Bucket } from './backups.ts';

const root = resolve(import.meta.dirname, '..');

// Credentials live in .env (see .env.example).
try {
	process.loadEnvFile(resolve(root, '.env'));
} catch (err) {
	if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
}

const env = process.env;
const dataDir = env.DATA_DIR ?? resolve(root, 'data');
const accounts = openAccounts(resolve(dataDir, 'accounts.db'));
// Crash reports (crashes.ts), from the app and the server, for the admin page.
const crashes = crashLog(accounts);
// The usage log (usage.ts): counts per household per day, for the admin page.
const usage = usageLog(accounts);
usage.start();
// What asking Claude costs (aiLog.ts): per household per day, for the admin page and the plans' limits to come.
const ai = aiLog(accounts);
ai.forgetOld();
// When each household asked AI in the last day, for its daily limit (claudeLimit.ts).
const asks = askLog(accounts);
asks.forgetOld();
setInterval(() => asks.forgetOld(), 3_600_000).unref();
const list = (s?: string) =>
	(s ?? '')
		.split(',')
		.map((x) => x.trim())
		.filter(Boolean);
// Premium bought through Apple (purchases.ts): for the app's bundle ID and its number in the App Store.
const bought = purchases(accounts);
const apple = appleStore({
	bundleId: list(env.APPLE_APP_IDS)[0] || 'com.sprigfamily.app',
	appId: Number(env.APPLE_APP_STORE_ID) || 6835357587,
	// App Store Connect → Users and Access → Integrations → In-App Purchase.
	key:
		env.APPLE_IAP_KEY && env.APPLE_IAP_KEY_ID && env.APPLE_IAP_ISSUER_ID
			? { key: env.APPLE_IAP_KEY, keyId: env.APPLE_IAP_KEY_ID, issuerId: env.APPLE_IAP_ISSUER_ID }
			: undefined,
});
const askDue = () => void askAfterDue(bought, apple, (err) => server.app.log.warn({ err }, 'asking Apple failed'));
setInterval(askDue, 6 * 3_600_000).unref();
// Free or Premium (plans.ts). No plan limits anyone until PLANS_ON=1.
const plan = plans(accounts, {
	on: env.PLANS_ON === '1',
	adminEmail: env.ADMIN_EMAIL,
	usesThisMonth: ai.usesThisMonth,
	subscription: bought.of,
});
setInterval(() => ai.forgetOld(), 24 * 3_600_000).unref();
// The server's own health (health.ts): memory, disk, how busy, how fast, syncs behind; for the admin page.
const health = serverHealth({
	dataDir,
	households: () => households,
	householdCount: () => (accounts.prepare('SELECT COUNT(*) AS n FROM households').get() as { n: number }).n,
});
relativizePaths(accounts, dataDir);

// With an Anthropic key, Say it and Snap it read what's said or photographed (sent to the Anthropic API).
// Who calendar events are for is sorted in plain code (people.ts), never by AI.
const understand = env.ANTHROPIC_API_KEY ? claudeUnderstand() : undefined;
const readRecipe = env.ANTHROPIC_API_KEY ? claudeReadRecipe() : undefined;
const dishIdeas = env.ANTHROPIC_API_KEY ? claudeDishIdeas() : undefined;
const surprise = env.ANTHROPIC_API_KEY ? claudeSurprise() : undefined;
// Drive times and address suggestions are the service's own key, for every household.
const travel = env.GOOGLE_MAPS_API_KEY ? googleRoutes(env.GOOGLE_MAPS_API_KEY) : undefined;
const places = env.GOOGLE_MAPS_API_KEY ? googlePlaces(env.GOOGLE_MAPS_API_KEY) : undefined;
// Each person connects their own Google Calendar: the same Google client as signing in, plus its secret.
const oauth =
	env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
		? googleOAuth(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET)
		: undefined;
const secrets = sealer(loadKey(env.SECRET_KEY, resolve(dataDir, 'secret.key')));
// Alerts on phones: the server's own push keys (VAPID_*), or a key file made on first start.
// The iPhone app's alerts go through Apple, with the team's push key (APNS_*), for the app's bundle ID.
const push = {
	...webPusher(
		loadVapid({ publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY }, resolve(dataDir, 'vapid.json')),
		env.VAPID_SUBJECT || (env.PUBLIC_URL?.startsWith('https://') ? env.PUBLIC_URL : 'mailto:alerts@sprig.example'),
	),
	apple:
		env.APNS_KEY && env.APNS_KEY_ID && env.APNS_TEAM_ID
			? applePusher({
					key: env.APNS_KEY,
					keyId: env.APNS_KEY_ID,
					teamId: env.APNS_TEAM_ID,
					topic: env.APNS_TOPIC || list(env.APPLE_APP_IDS)[0] || 'com.sprigfamily.app',
				})
			: undefined,
};

// Weather from Apple (WeatherKit), with its own key (WEATHERKIT_*); without one, Open-Meteo's.
const weatherKitTeam = env.WEATHERKIT_TEAM_ID || env.APNS_TEAM_ID;
const appleWeatherSource =
	env.WEATHERKIT_KEY && env.WEATHERKIT_KEY_ID && weatherKitTeam
		? appleWeather({
				key: env.WEATHERKIT_KEY,
				keyId: env.WEATHERKIT_KEY_ID,
				teamId: weatherKitTeam,
				serviceId: env.WEATHERKIT_SERVICE_ID || list(env.APPLE_APP_IDS)[0] || 'com.sprigfamily.app',
			})
		: undefined;

const households = householdRegistry((h) => {
	const db = openDb(fromStored(dataDir, h.db_file));
	// Phones that changes made here wait for are woken to save them (phoneWake.ts).
	const phoneWake = phoneWaker(db, push.apple, (err) => app.log.error({ err }, 'waking phones failed'));
	// The household from before accounts keeps the .env iCloud and Reminders setup. Every household
	// connects its own: Google sign-in per person, and iCloud with an app-specific password.
	const legacy = h.legacy === 1;
	const sync =
		legacy && env.ICLOUD_APPLE_ID && env.ICLOUD_APP_PASSWORD
			? createSync(db, new ICloudSource(env.ICLOUD_APPLE_ID, env.ICLOUD_APP_PASSWORD))
			: null;
	// On a Mac running the wall itself, the server can sync Reminders: directly (REMINDERS_MAC=1), or by
	// running a Shortcut (REMINDERS_SHORTCUT names it). On the Pi, phones run the Shortcut instead.
	let reminders: ReturnType<typeof syncRunner> | null = null;
	let google: ReturnType<typeof googleCalendars> | null = null;
	let icloud: ReturnType<typeof icloudCalendars> | null = null;
	let apps: ReturnType<typeof calendarApps> | null = null;
	const app = buildApp(db, {
		photosDir: fromStored(dataDir, h.photos_dir),
		appleWeather: appleWeatherSource,
		// Not while developing: a nearly full laptop is no reason to refuse a photo.
		disk: env.NODE_ENV === 'production' ? diskOf(dataDir) : undefined,
		onServerError: (err, where) => crashes.server(err, { ...where, householdId: h.id }),
		onUsage: (metric) => usage.count(h.id, metric),
		plan: plan.household(h.id),
		asks: asks.household(h.id),
		onAi: (call) => ai.record(h.id, call),
		onTiming: health.timing,
		sync: () =>
			combineStatus([...(sync ? [sync.status] : []), ...(google?.statuses() ?? []), ...(icloud?.statuses() ?? [])]),
		// Started just below, once the app's logger exists.
		google: oauth
			? { list: () => google?.list() ?? [], remove: (id) => google?.remove(id) ?? Promise.resolve(false) }
			: undefined,
		icloud: {
			list: () => icloud?.list() ?? [],
			remove: (id) => icloud?.remove(id) ?? Promise.resolve(false),
			connect: (c) => icloud!.connect(c),
		},
		calendarApps: () => apps!,
		syncNow: () => Promise.all([sync?.now(), google?.now(), icloud?.now(), apps?.now()]).then(() => {}),
		// Any household can connect iCloud or Google, so edits to its calendars can always be sent back.
		syncedEdits: {
			store: (key) => (key === 'icloud' ? sync?.store : (icloud?.store(key) ?? google?.store(key))) ?? null,
			soon: () => {
				if (sync?.canWrite) sync.soon();
				icloud?.soon();
				google?.soon();
				phoneWake.soon();
			},
			now: () => {
				if (sync?.canWrite) sync.sendNow();
				icloud?.sendNow();
				google?.sendNow();
				phoneWake.soon(1_000);
			},
		},
		remindersToken: legacy ? env.REMINDERS_TOKEN || undefined : undefined,
		onRemindersChanged: () => reminders?.soon(),
		// No Undo to wait for; a moment, so a run of ticks is one wake.
		onLinkedListChanged: () => phoneWake.soon(3_000),
		onMemberRemoved: (memberId) => {
			accounts.prepare('DELETE FROM memberships WHERE household_id = ? AND member_id = ?').run(h.id, memberId);
			// Their connections went with them.
			google?.refresh();
			icloud?.refresh();
		},
		travel,
		places,
		push,
		understand,
		readRecipe,
		dishIdeas,
		surprise,
	});
	sync?.start(app.log);
	// Activity history older than 2 years goes (retention.ts): now, then each day.
	const forget = () => {
		try {
			const gone = deleteOldHistory(db);
			if (gone) app.log.info({ gone }, 'deleted old activity history');
		} catch (err) {
			app.log.error({ err }, 'deleting old activity history failed');
		}
	};
	forget();
	const forgetDaily = setInterval(forget, 24 * 3_600_000);
	forgetDaily.unref();
	if (oauth) {
		google = googleCalendars(db, {
			oauth,
			sealer: secrets,
			log: app.log,
			// Google can only call a public https address, so only when hosted (googleWatch.ts).
			notifyAddress: env.PUBLIC_URL?.startsWith('https://')
				? `${env.PUBLIC_URL.replace(/\/$/, '')}/api/google/notify/${h.id}`
				: undefined,
		});
		google.refresh();
	}
	icloud = icloudCalendars(db, { sealer: secrets, log: app.log });
	icloud.refresh();
	apps = calendarApps(db, { sealer: secrets, log: app.log });
	if (legacy && process.platform === 'darwin' && (env.REMINDERS_MAC === '1' || env.REMINDERS_SHORTCUT)) {
		const minutes = Number(env.REMINDERS_MINUTES ?? env.REMINDERS_SHORTCUT_MINUTES) || 5;
		reminders =
			env.REMINDERS_MAC === '1'
				? syncRunner('Reminders sync', macRemindersSync(db), minutes * 60_000, app.log)
				: syncRunner(
						`The "${env.REMINDERS_SHORTCUT}" Shortcut`,
						runShortcut(env.REMINDERS_SHORTCUT!),
						minutes * 60_000,
						app.log,
					);
		reminders.start();
	}
	return {
		app,
		db,
		google: google ?? undefined,
		syncStatuses: () => [...(sync ? [sync.status] : []), ...(google?.statuses() ?? []), ...(icloud?.statuses() ?? [])],
		async disconnect(memberId) {
			for (const kind of [google, icloud])
				for (const c of kind?.list() ?? []) if (c.memberId === memberId) await kind!.remove(c.id);
		},
		async close() {
			clearInterval(forgetDaily);
			sync?.stop();
			google?.stop();
			icloud?.stop();
			apps?.stop();
			reminders?.stop();
			await app.close();
			db.close();
		},
	};
});

// Without an email service, codes are printed in the server's log: while developing, or when hosted
// with EMAIL_CODES_IN_LOG=1 (a trial, where you read them out of `fly logs`). RESEND_API_KEY sends them.
const sendCode: SendCode | undefined =
	env.RESEND_API_KEY && env.EMAIL_FROM
		? resendSender(env.RESEND_API_KEY, env.EMAIL_FROM, env.PUBLIC_URL || 'https://sprig-family.com')
		: env.NODE_ENV !== 'production' || env.EMAIL_CODES_IN_LOG === '1'
			? async (email, code, purpose = 'sign-in') =>
					console.log(
						`${purpose === 'pin' ? 'PIN' : purpose === 'consent' ? 'Consent' : purpose === 'consented' ? 'Consent given' : 'Sign-in'} code for ${email}: ${code}`,
					)
			: undefined;

const server = buildServer(accounts, households, {
	dataDir,
	onSignIn: (householdId, how) => usage.count(householdId, `signin:${how}`),
	webDist: resolve(root, 'web/dist'),
	google: env.GOOGLE_CLIENT_ID
		? {
				clientId: env.GOOGLE_CLIENT_ID,
				verify: googleVerifier([env.GOOGLE_CLIENT_ID, ...list(env.GOOGLE_APP_CLIENT_IDS)]),
				signInCode: env.GOOGLE_CLIENT_SECRET
					? googleSignInCode(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET)
					: undefined,
			}
		: undefined,
	apple: env.APPLE_SERVICE_ID
		? { clientId: env.APPLE_SERVICE_ID, verify: appleVerifier([env.APPLE_SERVICE_ID, ...list(env.APPLE_APP_IDS)]) }
		: undefined,
	sendCode,
	// App Review's account (docs/app-store.md): REVIEW_EMAIL signs in with REVIEW_CODE, six digits.
	review:
		env.REVIEW_EMAIL && /^\d{6}$/.test(env.REVIEW_CODE ?? '')
			? { email: env.REVIEW_EMAIL.trim().toLowerCase(), code: env.REVIEW_CODE! }
			: undefined,
	googleCalendar: oauth,
	publicUrl: env.PUBLIC_URL || undefined,
	// Passkeys belong to the site's own domain; while developing, to localhost.
	passkeys: env.PUBLIC_URL
		? { rpID: new URL(env.PUBLIC_URL).hostname, origins: [new URL(env.PUBLIC_URL).origin] }
		: { rpID: 'localhost' },
	// Hosted behind the host's HTTPS proxy: TRUST_PROXY=1, believing only the address that proxy adds (the
	// last in X-Forwarded-For). Believing them all would let anyone claim any address and dodge the limits.
	trustProxy: env.TRUST_PROXY === '1' ? oneHop : 'loopback',
	// On Fly, its own header says who's calling (X-Forwarded-For ends with one of Fly's servers).
	clientIpHeader: env.FLY_APP_NAME ? 'fly-client-ip' : undefined,
	// The admin page: for ADMIN_EMAIL only; OWN_EMAILS are your test accounts, marked as yours.
	admin: env.ADMIN_EMAIL ? { email: env.ADMIN_EMAIL, own: list(env.OWN_EMAILS) } : undefined,
	plans: plan,
	purchases: { apple, kept: bought },
	crashes,
	health,
	// The test copy of the site (fly.test.toml) sets SITE_LABEL=test.
	siteLabel: env.SITE_LABEL || undefined,
});

// Something nothing caught (the server stops, as before, and the host starts it again): noted first.
process.on('uncaughtExceptionMonitor', (err, origin) => crashes.server(err, { route: origin }));
// Crash reports go 90 days after they were last seen: now, then each day.
crashes.forgetOld();
setInterval(() => crashes.forgetOld(), 24 * 3_600_000).unref();

// The household from before accounts (data/calendar.db) is kept; claim it with the code this logs.
adoptLegacy(
	accounts,
	dataDir,
	env.DB_PATH ?? resolve(dataDir, 'calendar.db'),
	env.PHOTOS_DIR ?? resolve(dataDir, 'photos'),
	(msg) => server.app.log.warn(msg),
);
// Every household's calendars sync from the start, not only once someone signs in. (Fine while there
// are a few households; with many, this would start them as they're used.)
for (const h of accounts.prepare('SELECT * FROM households').all() as HouseholdRow[]) {
	households.get(h).catch((err) => server.app.log.error(err));
}

// Deleted households' backups are cleared from the storage bucket (fly storage create sets these).
if (env.BUCKET_NAME && env.AWS_ENDPOINT_URL_S3 && env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY) {
	const bucket = s3Bucket({
		endpoint: env.AWS_ENDPOINT_URL_S3,
		bucket: env.BUCKET_NAME,
		accessKeyId: env.AWS_ACCESS_KEY_ID,
		secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
		region: env.AWS_REGION,
	});
	clearBackupsHourly(accounts, bucket, (err) => server.app.log.error(err, 'clearing deleted backups'));
}

// Localhost only by default. Set HOST=0.0.0.0 to reach it from phones on your Wi-Fi, or when hosted.
const host = env.HOST ?? '127.0.0.1';
const port = Number(env.PORT ?? 3000);

server.app.listen({ host, port }).catch((err) => {
	server.app.log.error(err);
	process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
	process.on(sig, async () => {
		await server.close();
		usage.stop();
		accounts.close();
		process.exit(0);
	});
}
