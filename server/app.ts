import { join } from 'node:path';
import { logger } from './logging.ts';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import type { DB } from './db.ts';
import { registerMembers } from './members.ts';
import { registerCalendarApps, type CalendarApps } from './calendarApps.ts';
import { registerCalendars, type CalendarOptions, type SyncedEdits } from './calendars.ts';
import { registerPhoneCalendars } from './phoneCalendars.ts';
import { registerTasks } from './tasks.ts';
import { registerTaskLists } from './taskLists.ts';
import { registerRewards } from './rewards.ts';
import { registerMoments } from './moments.ts';
import { registerPotty } from './potty.ts';
import { registerGoals } from './goals.ts';
import { registerTravel, type Estimator } from './travel.ts';
import { registerPlaces, type PlaceSearch } from './places.ts';
import { registerWeather } from './weather.ts';
import type { AppleWeather } from './weatherKit.ts';
import { registerPhotos } from './photos.ts';
import { registerDaily } from './daily.ts';
import { registerGuard } from './auth.ts';
import { canWear } from '../shared/plans.ts';
import { registerPlan, registerPlanAi, type HouseholdPlan } from './plans.ts';
import type { Billed } from './aiLog.ts';
import { asksClaude, registerClaudeLimit, type Asks } from './claudeLimit.ts';
import { registerUploads, uploadLimits, type Disk, type UploadLimits } from './uploadLimits.ts';
import { registerPrivacyGuard } from './privacy.ts';
import { registerReminders } from './reminders.ts';
import { registerLists } from './lists.ts';
import { registerReminderLinks } from './reminderLinks.ts';
import { registerPush, sendBadges, type Pusher } from './push.ts';
import { registerBadges } from './badges.ts';
import { registerDayPlans } from './dayPlans.ts';
import { registerPackLists } from './packLists.ts';
import { registerEventAlerts } from './eventAlerts.ts';
import { registerSpecialReminders } from './specialReminders.ts';
import { registerCapture, type Understand } from './capture.ts';
import { registerRecipes, type ReadRecipeFn } from './recipes.ts';
import { registerRecipeShopping } from './recipeShopping.ts';
import { registerCook } from './cook.ts';
import { registerRecipeShare } from './recipeShare.ts';
import { registerMeals } from './meals.ts';
import { registerDishIdeas, type IdeasFn, type SurpriseFn } from './dishIdeas.ts';
import { registerLearn } from './learn.ts';
import { registerEvents } from './events.ts';
import { schemaOf } from './schemas.ts';
import { watchServerErrors } from './crashes.ts';
import { watchUsage } from './usage.ts';
import { watchTiming } from './health.ts';
import { SettingKey, SettingValue, type Settings } from '../shared/settings.ts';
import type { z } from 'zod';

export function buildApp(
	db: DB,
	opts: CalendarOptions & {
		webDist?: string;
		/** Shared secret the phones' Reminders Shortcut sends; without it, Reminders sync is off. */
		remindersToken?: string;
		/** Called after a list is changed on the wall, so the change can be sent to Reminders soon. */
		onRemindersChanged?: () => void;
		/** Called after a change that a phone's linked Reminders list may need (reminderLinks.ts), so it's woken. */
		onLinkedListChanged?: () => void;
		/** Drive-time lookups (Google Maps); without it, travel times are off. */
		travel?: Estimator;
		/** Address suggestions while typing (Google Places); without it, the address is plain text. */
		places?: PlaceSearch;
		/**
		 * Edits to synced events: present when they can be sent to iCloud; soon() sends a new edit after
		 * the Undo window. Without it, synced events are read-only.
		 */
		syncedEdits?: SyncedEdits;
		/** Where album photos are stored; without it, the album is off. */
		photosDir?: string;
		/** How the daily joke, quote and events are fetched (replaced in tests). */
		dailyFetch?: typeof fetch;
		/** How weather lookups reach the internet (replaced in tests). */
		weatherFetch?: typeof fetch;
		/** Apple's weather (WeatherKit), the main source; without it, Open-Meteo's. */
		appleWeather?: AppleWeather;
		/** Called after a person is removed, so their sign-ins to this household go too. */
		onMemberRemoved?: (memberId: string) => void;
		/** Alerts on people's phones (web push); without it, they're off. */
		push?: Pusher;
		/** Reads what's said or a flyer's photo into things to add (Claude); without it, Say it and Snap are off. */
		understand?: Understand;
		/** Reads a recipe from pictures or a link (Claude); without it, recipes are typed in. */
		readRecipe?: ReadRecipeFn;
		/** Suggests dishes to try (Claude); without it, Dish ideas is off. */
		dishIdeas?: IdeasFn;
		/** Picks one dish for the weather (Claude); without it, Surprise me is off. */
		surprise?: SurpriseFn;
		/** Chance, from 0 to 1, for Surprise me's book or new (replaced in tests). */
		random?: () => number;
		/** How recipe links are fetched and their sites found (replaced in tests). */
		recipeFetch?: typeof fetch;
		recipeResolve?: (host: string) => Promise<{ address: string }[]>;
		/** How long Shopping and Cooking together's live answers wait for a change, and how often they look (shorter in tests). */
		liveLists?: { waitMs: number; lookMs: number };
		/** When this household has asked Claude (claudeLimit.ts); without it, kept in memory. */
		asks?: Asks;
		/** How much a household may ask Claude (claudeLimit.ts); tests make it small. */
		claudeLimits?: { perMinute: number; perDay: number };
		/** The disk uploads go on (uploadLimits.ts), so they stop before it's full; without it, it isn't checked. */
		disk?: Disk;
		/** How much a household may upload (uploadLimits.ts); tests make it small. */
		uploadLimits?: Partial<UploadLimits>;
		/** Told of each error that's the server's fault, for crash reports (crashes.ts). */
		onServerError?: (err: Error, where: { method: string; route?: string }) => void;
		/** Told of each change that went through, by route, for the usage log (usage.ts). */
		onUsage?: (metric: string) => void;
		/** Other apps' calendars (calendarApps.ts); without it, they're off. */
		calendarApps?: () => CalendarApps;
		/** What the household's plan allows (plans.ts); without it, no plan's limits. */
		plan?: HouseholdPlan;
		/** Told what each call to Claude took (aiLog.ts). */
		onAi?: Billed;
		/** Told how long each answer took, by route, for the server health (health.ts). */
		onTiming?: (route: string, ms: number) => void;
	} = {},
) {
	// trustProxy: behind Tailscale's HTTPS (tailscale serve), so the device's address and https are seen.
	const app = Fastify({ logger: logger(), trustProxy: 'loopback' });
	if (opts.onServerError) watchServerErrors(app, opts.onServerError);
	if (opts.onUsage) watchUsage(app, opts.onUsage);
	if (opts.onTiming) watchTiming(app, opts.onTiming);

	// Parent-only changes need a guardian (or a device unlocked with a guardian's PIN).
	registerGuard(app);
	// Events someone can't see (privacy.ts) can't be opened or changed either.
	registerPrivacyGuard(app, db);
	// Asking Claude: a fair amount per household (claudeLimit.ts).
	// Its plan's month first, so a refusal there isn't counted as asking.
	if (opts.plan) registerPlanAi(app, opts.plan, asksClaude);
	registerClaudeLimit(app, opts.claudeLimits, opts.asks);

	// ---- The family (members.ts) --------------------------------------------
	registerMembers(app, db, opts);

	// ---- Events, and edits waiting for iCloud (events.ts) ------------------
	registerEvents(app, db, opts.syncedEdits, opts.liveLists);

	// ---- Synced calendars, sync status and calendar accounts (calendars.ts) --
	registerCalendars(app, db, opts);
	if (opts.calendarApps) registerCalendarApps(app, db, opts.calendarApps, opts.plan?.apps);
	registerPhoneCalendars(app, db);

	registerTasks(app, db);
	registerTaskLists(app, db);
	registerRewards(app, db);
	registerMoments(app, db);
	registerPotty(app, db);
	registerGoals(app, db);
	registerTravel(app, db, opts.travel);
	registerPlaces(app, db, opts.places);
	registerWeather(app, db, opts.weatherFetch, opts.appleWeather);
	registerDaily(app, db, opts.dailyFetch);
	// How much may be uploaded, the album's and recipes' together (uploadLimits.ts).
	const uploads = uploadLimits(db, {
		dir: opts.photosDir,
		limits: opts.uploadLimits,
		disk: opts.disk,
		planBytes: opts.plan?.bytes,
		free: () => opts.plan?.now()?.plan === 'free',
	});
	if (opts.photosDir) registerUploads(app, uploads);
	registerPlan(app, opts.plan, uploads);
	if (opts.photosDir) registerPhotos(app, db, opts.photosDir, uploads);
	registerReminders(app, db, opts.remindersToken, opts.onRemindersChanged);
	registerLists(app, db, opts.liveLists);
	registerReminderLinks(app, db, opts.onLinkedListChanged);
	registerPush(app, db, opts.push);
	registerSpecialReminders(app, db);
	registerEventAlerts(app, db);
	registerBadges(app, db, (memberId) => {
		if (opts.push) void sendBadges(db, opts.push, memberId, app.log).catch((err) => app.log.error(err));
	});
	registerDayPlans(app, db);
	registerPackLists(app, db);
	registerCapture(app, db, opts.understand, opts.onAi);
	// Recipe pictures sit beside the album's.
	registerRecipes(app, db, {
		dir: opts.photosDir && join(opts.photosDir, 'recipes'),
		uploads,
		read: opts.readRecipe,
		billed: opts.onAi,
		fetchImpl: opts.recipeFetch,
		resolve: opts.recipeResolve,
	});
	registerRecipeShopping(app, db, opts.liveLists);
	registerCook(app, db, { dir: opts.photosDir && join(opts.photosDir, 'recipes'), live: opts.liveLists });
	registerRecipeShare(app, db, { dir: opts.photosDir && join(opts.photosDir, 'recipes') });
	registerDishIdeas(app, db, opts.dishIdeas, opts.surprise, opts.random, opts.onAi);
	registerMeals(app, db);
	registerLearn(app, db, opts.push);

	// ---- Display settings (key/value, for things like UI scale) -------------
	app.get('/api/settings', async (): Promise<Settings> => {
		const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
		return Object.fromEntries(rows.map((r) => [r.key, JSON.parse(r.value)]));
	});

	app.put<{ Params: z.infer<typeof SettingKey>; Body: SettingValue }>(
		'/api/settings/:key',
		{ schema: { params: schemaOf(SettingKey), body: schemaOf(SettingValue) } },
		async (req, reply) => {
			// The household's accent and texture (the wall wears them) are the account holder's picks.
			const { key } = req.params;
			if ((key === 'accent' || key === 'texture') && req.raw.viewer && !req.raw.viewer.holder) {
				return reply.code(403).send({ error: `The wall's ${key} follows the account holder's` });
			}
			// A texture its plan doesn't have can't be picked; one worn already can stay.
			const textures = key === 'texture' ? opts.plan?.textures() : null;
			if (textures) {
				const worn = db.prepare(`SELECT value FROM settings WHERE key = 'texture'`).get() as
					{ value: string } | undefined;
				if (!canWear(String(req.body.value), textures, worn ? String(JSON.parse(worn.value)) : ''))
					return reply.code(402).send({ error: 'That texture is part of Premium', premium: true });
			}
			db.prepare(
				'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
			).run(req.params.key, JSON.stringify(req.body.value));
			const set: Settings = { [req.params.key]: req.body.value };
			return set;
		},
	);

	// ---- Built UI (production) ---------------------------------------------
	if (opts.webDist && existsSync(opts.webDist)) {
		app.register(fastifyStatic, { root: opts.webDist });
	}

	return app;
}
