import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import webpush from 'web-push';
import type { DB } from './db.ts';
import { kidIds } from './privacy.ts';
import { alertsDue } from './eventAlerts.ts';
import { taskAlertsDue } from './taskAlerts.ts';
import { badgesFor } from './badges.ts';
import { packEvents } from './packLists.ts';
import { leftToPack, seesEvent, specialRemindersAround } from './specialReminders.ts';
import { dateOfKey } from '../shared/dayPlans.ts';
import { alertWhen } from '../shared/eventAlerts.ts';
import { inLabel } from '../shared/specialReminders.ts';
import { dayIn } from '../shared/days.ts';
import { schemaOf } from './schemas.ts';
import {
	appleEndpoint,
	PUSH_ON_ONE_OF,
	PushOff,
	PushOn,
	TimerAlerts,
	type AppleDevice,
	type PushKey,
	type Subscription,
} from '../shared/push.ts';
import type { ApplePusher } from './apns.ts';
import type { z } from 'zod';

// Alerts on people's phones (web push): reminders on Sprig's lists and tasks as they come due, time to leave,
// and reminders on special days. A grown-up turns them on per device; the browser gives a subscription (the
// iPhone app its Apple device token), kept here with whose device it is and its time zone. Kid and wall devices don't get them. Sending is replaced in tests.

/** A browser's push subscription (shared/push.ts). */
export type { Subscription };
/** What the service worker shows (web/public/sw.js); `tag` keeps one alert per thing. */
export interface Alert {
	title: string;
	body: string;
	url: string;
	tag: string;
	/** The iPhone app icon's number (badges.ts), filled in for each device as it's sent. */
	badge?: number;
}

export interface Pusher {
	/** The key browsers subscribe with. */
	publicKey: string;
	/** Throws an error with `statusCode` when the push service turns it down (404 or 410: gone). */
	send(sub: Subscription, alert: Alert): Promise<void>;
	/** Alerts to the iPhone app (apns.ts), when the server has Apple's push key. */
	apple?: ApplePusher;
}

/** VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY (hosted), or a key file made the first time (your own machine). */
export function loadVapid(env: { publicKey?: string; privateKey?: string }, file: string) {
	if (env.publicKey && env.privateKey) return { publicKey: env.publicKey, privateKey: env.privateKey };
	if (!existsSync(file)) {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, JSON.stringify(webpush.generateVAPIDKeys()), { mode: 0o600 });
	}
	return JSON.parse(readFileSync(file, 'utf8')) as { publicKey: string; privateKey: string };
}

/** `subject`: an https URL or mailto: the push services can reach the sender at. */
export function webPusher(keys: { publicKey: string; privateKey: string }, subject: string): Pusher {
	const vapidDetails = { subject, ...keys };
	return {
		publicKey: keys.publicKey,
		async send(sub, alert) {
			// A reminder is stale after a day; push services drop it rather than deliver it late.
			await webpush.sendNotification(sub, JSON.stringify(alert), { vapidDetails, TTL: 86_400, urgency: 'high' });
		},
	};
}

interface DeviceRow {
	id: string;
	/** A browser's push endpoint, or `apple:` and the app's token. */
	endpoint: string;
	/** JSON: a browser's Subscription, or the app's AppleDevice. */
	subscription: string;
	member_id: string | null;
	time_zone: string;
	created_at: string;
	/** The app icon's number last sent (iPhones). */
	badge?: number | null;
}

const realZone = (tz: string) => {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: tz });
		return true;
	} catch {
		return false;
	}
};

export { atLocal } from '../shared/prepTimes.ts';
import { atLocal } from '../shared/prepTimes.ts';

/** A reminder with a day but no time comes due at this hour, on each phone's own clock. */
const DAY_HOUR = 8;
/** One that came due longer ago than this isn't sent (the server was off, or it was set late). */
const STALE = 12 * 3_600_000;

/** Who gets an alert about something for `memberIds`: those grown-ups, or every one when it's for anyone or a kid. */
function devicesFor(db: DB, memberIds: string[]) {
	const all = db.prepare('SELECT * FROM push_devices').all() as DeviceRow[];
	const kids = kidIds(db);
	if (memberIds.length === 0 || memberIds.some((id) => kids.has(id))) return all;
	return all.filter((d) => d.member_id && memberIds.includes(d.member_id));
}

/** Every grown-up's device (not a kid's own). */
export function grownUpDevices(db: DB) {
	const kids = kidIds(db);
	return (db.prepare('SELECT * FROM push_devices').all() as DeviceRow[]).filter(
		(d) => !d.member_id || !kids.has(d.member_id),
	);
}

/** When a reminder comes due on this device. */
const dueAt = (due: string, d: DeviceRow) =>
	due.length === 10 ? atLocal(due, DAY_HOUR, d.time_zone) : Date.parse(due);

/** A time to leave is sent only this soon after it comes up (the wall shows it until the event). */
const LEAVE_STALE = 30 * 60_000;

/** Sends what has come due: reminders on Sprig's lists, time to leave, and special days. Run every minute. */
export async function sendDue(db: DB, pusher: Pusher, now = new Date(), log?: FastifyInstance['log']) {
	const t = now.getTime();
	// Noted sends are kept a month (long after anything could come due again).
	db.prepare('DELETE FROM push_sent WHERE sent_at < ?').run(new Date(t - 30 * 86_400_000).toISOString());

	const items = db
		.prepare(
			`SELECT i.id, i.title, i.due, i.member_id, l.title AS list, m.name,
      -- Reminders alerts at this time on the phone the list is linked on (reminderLinks.ts), so Sprig doesn't there.
      (SELECT k.wake_token FROM reminder_pairs p JOIN reminder_links k ON k.list_id = p.list_id
        WHERE p.item_id = i.id AND p.alarm = 1 AND k.lost IS NULL
          AND (p.due = i.due OR datetime(p.due) = datetime(strftime('%Y-%m-%dT%H:%M:00', i.due)))) AS rings_on
    FROM list_items i JOIN lists l ON l.id = i.list_id LEFT JOIN members m ON m.id = i.member_id
    WHERE i.done = 0 AND i.due IS NOT NULL`,
		)
		.all() as {
		id: string;
		title: string;
		due: string;
		member_id: string | null;
		list: string;
		name: string | null;
		rings_on: string | null;
	}[];
	for (const it of items) {
		const ready = devicesFor(db, it.member_id ? [it.member_id] : []).filter((d) => {
			if (it.rings_on && d.endpoint.toLowerCase() === `apple:${it.rings_on}`.toLowerCase()) return false;
			const at = dueAt(it.due, d);
			return at <= t && t - at < STALE && at >= Date.parse(d.created_at);
		});
		if (!ready.length) continue;
		// The when is in the key, so moving it sends it again.
		await sendOnce(
			db,
			pusher,
			ready,
			`item:${it.id}:${it.due}`,
			{
				title: `⏰ ${it.title}`,
				body: it.name ? `${it.list} · ${it.name}` : it.list,
				url: '/#lists',
				tag: `item:${it.id}`,
			},
			log,
		);
	}
	// Time to leave (travel.ts), to the phones of who the event is for.
	const leaving = db
		.prepare(
			`SELECT a.id, a.event_id, a.title, a.destination, a.drive_minutes, a.leave_at, a.remind_at,
      (SELECT json_group_array(member_id) FROM event_members WHERE event_id = a.event_id) AS member_ids
    FROM leave_alerts a WHERE a.dismissed_at IS NULL AND a.remind_at <= ? AND a.remind_at > ? AND a.arrive_by > ?`,
		)
		.all(now.toISOString(), new Date(t - LEAVE_STALE).toISOString(), now.toISOString()) as {
		id: string;
		title: string;
		destination: string;
		drive_minutes: number;
		leave_at: string;
		remind_at: string;
		member_ids: string;
	}[];
	for (const a of leaving) {
		for (const d of devicesFor(db, JSON.parse(a.member_ids) as string[])) {
			if (Date.parse(a.remind_at) < Date.parse(d.created_at)) continue;
			// The leave time on each phone's own clock.
			const by = new Intl.DateTimeFormat('en-US', { timeZone: d.time_zone, hour: 'numeric', minute: '2-digit' }).format(
				new Date(a.leave_at),
			);
			await sendOnce(
				db,
				pusher,
				[d],
				`leave:${a.id}`,
				{
					title: `🚗 Time to leave for ${a.title}`,
					body: `Leave by ${by} · ${a.drive_minutes} min to ${a.destination}`,
					url: '/#today',
					tag: `leave:${a.id}`,
				},
				log,
			);
		}
	}
	// Alerts on events (eventAlerts.ts), to the phones of who set them.
	for (const d of grownUpDevices(db)) {
		for (const a of alertsDue(db, d.member_id, d.time_zone, now)) {
			const when = new Date(a.allDay ? `${a.start}T12:00:00Z` : a.start).toLocaleString('en-US', {
				timeZone: a.allDay ? 'UTC' : d.time_zone,
				// Within the day, the time says enough.
				...(a.allDay || a.minutes >= 1440 ? { weekday: 'long', month: 'long', day: 'numeric' } : {}),
				...(a.allDay ? {} : { hour: 'numeric', minute: '2-digit' }),
			});
			await sendOnce(
				db,
				pusher,
				[d],
				`alert:${a.key}:${a.start}:${a.minutes}`,
				{
					title: `📅 ${a.title}`,
					body: [alertWhen(a.minutes, a.allDay), when, a.location].filter(Boolean).join(' · '),
					url: '/#today',
					// Its own, so a later one doesn't quietly take the place of one still showing.
					tag: `alert:${a.minutes}:${a.eventId}`,
				},
				log,
			);
		}
	}
	// Alerts on tasks (taskAlerts.ts).
	const kids = kidIds(db);
	for (const d of grownUpDevices(db)) {
		for (const a of taskAlertsDue(db, d, now, kids)) {
			await sendOnce(
				db,
				pusher,
				[d],
				a.key,
				{ title: `⏰ ${a.title}`, body: a.body, url: '/#tasks', tag: `task:${a.taskId}` },
				log,
			);
		}
	}
	// Saved pack lists join the events that call for one, before what's on them is sent.
	if (db.prepare('SELECT 1 FROM special_reminders WHERE pack = 1 LIMIT 1').get()) packEvents(db, now);
	// Special days (specialReminders.ts), to the phones of whoever the reminder's for, by each phone's own day.
	for (const d of grownUpDevices(db)) {
		const dayOf = dayIn(d.time_zone);
		// Things on one event's list due at the same time are one alert.
		const together = new Map<string, { keys: string[]; left: Map<string, string>; notes: Set<string>; alert: Alert }>();
		for (const r of specialRemindersAround(db, dayOf(now.toISOString()), dayOf)) {
			if (r.member_id !== d.member_id) continue;
			const [hour, minute] = r.time ? r.time.split(':').map(Number) : [DAY_HOUR, 0];
			const at = r.at ?? atLocal(r.remindOn, hour, d.time_zone, minute);
			if (!(at <= t && t - at < STALE && at >= Date.parse(d.created_at))) continue;
			// One for someone else, or with the list: never of an event they can't see.
			if ((r.set_by || r.pack) && r.eventId && !seesEvent(db, r.member_id, r.eventId)) continue;
			// At a time that was picked, or to pack: no use once it's begun.
			if ((r.time || r.pack) && r.start && !r.allDay && Date.parse(r.start) <= t) continue;
			const pack = r.pack && r.eventId ? leftToPack(db, r.eventId, r.item_id) : null;
			// Everything's in the bag: nothing to say.
			if (pack?.any && !pack.left.length) continue;
			const when = inLabel(r.before);
			// The day, and an event's time ("Friday, November 20, 5:30 PM"; just the time when it's hours away).
			const day = new Date(`${r.day}T12:00:00`).toLocaleDateString('en-US', {
				weekday: 'long',
				month: 'long',
				day: 'numeric',
			});
			const time =
				r.start && !r.allDay
					? new Date(r.start).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: d.time_zone })
					: null;
			const date = r.at && time ? time : time ? `${day}, ${time}` : day;
			const key = `special:${r.id}:${r.start ?? r.day}`;
			const alert = { url: '/#today', tag: `special:${r.id}` };
			if (pack?.any) {
				if (db.prepare('SELECT 1 FROM push_sent WHERE device_id = ? AND key = ?').get(d.id, key)) continue;
				const spot = `${r.eventId} ${at}`;
				const one = together.get(spot) ?? {
					keys: [],
					left: new Map<string, string>(),
					notes: new Set<string>(),
					alert: { ...alert, title: `☑️ ${r.name}`, body: `${when[0].toUpperCase()}${when.slice(1)} · ${date}` },
				};
				one.keys.push(key);
				for (const x of pack.left) one.left.set(x.id, x.title);
				if (r.note) one.notes.add(r.note);
				together.set(spot, one);
				continue;
			}
			await sendOnce(
				db,
				pusher,
				[d],
				key,
				{
					// A special day or an event by name ("🎂 Mom's birthday is in a week"); one day by what to do then.
					...(dateOfKey(r.key)
						? {
								title: `${r.picture} ${r.note ?? 'Reminder'}`,
								body: `${when[0].toUpperCase()}${when.slice(1)} · ${date}`,
							}
						: { title: `${r.picture} ${r.name} is ${when}`, body: r.note ? `${r.note} · ${date}` : date }),
					...alert,
				},
				log,
			);
		}
		// By what's still to do.
		for (const { keys, left, notes, alert } of together.values()) {
			const body = [inWords([...left.values()]), ...notes, alert.body].join(' · ');
			await sendOnce(db, pusher, [d], keys[0], { ...alert, body }, log);
			// Sent, so all of them are.
			if (db.prepare('SELECT 1 FROM push_sent WHERE device_id = ? AND key = ?').get(d.id, keys[0]))
				for (const k of keys) db.prepare('INSERT OR IGNORE INTO push_sent (device_id, key) VALUES (?, ?)').run(d.id, k);
		}
	}
}

/** "Belt, gi, snack", or the first few and how many more. */
const inWords = (titles: string[], most = 5) =>
	titles.length > most + 1 ? `${titles.slice(0, most).join(', ')} and ${titles.length - most} more` : titles.join(', ');

/**
 * Sends `alert` to each device that hasn't had `key` yet, and notes it. Devices the push service says
 * are gone are forgotten.
 */
export async function sendOnce(
	db: DB,
	pusher: Pusher,
	devices: DeviceRow[],
	key: string,
	alert: Alert,
	log?: FastifyInstance['log'],
) {
	for (const d of devices) {
		if (db.prepare('SELECT 1 FROM push_sent WHERE device_id = ? AND key = ?').get(d.id, key)) continue;
		try {
			await deliver(db, pusher, d, alert);
			db.prepare('INSERT OR IGNORE INTO push_sent (device_id, key) VALUES (?, ?)').run(d.id, key);
		} catch (err) {
			const status = (err as { statusCode?: number }).statusCode;
			if (status === 404 || status === 410) db.prepare('DELETE FROM push_devices WHERE id = ?').run(d.id);
			// Anything else is tried again next minute.
			else log?.warn({ err, status }, 'An alert could not be sent');
		}
	}
}

/** A cooking timer is sent only this far ahead (a long braise is fine; a typo of days isn't kept). */
const TIMER_MOST = 24 * 3_600_000;

/**
 * Cooking timers (TimerAlerts): each one's alert set for the moment it ends, to the device it's running
 * on (unless it rings them as its own alarms) and the cook's own other devices (the phone in a pocket), as the in-app alarm may not be heard:
 * the screen off, Sprig closed, or an iPhone on silent. Kept in memory, by cook, device and recipe:
 * a restart while cooking loses them (the in-app alarm still rings).
 */
function timerAlerts(app: FastifyInstance, db: DB, pusher?: Pusher) {
	const waiting = new Map<string, NodeJS.Timeout[]>();
	const clear = (key: string) => {
		waiting.get(key)?.forEach(clearTimeout);
		waiting.delete(key);
	};
	app.addHook('onClose', async () => [...waiting.keys()].forEach(clear));

	app.put<{ Body: TimerAlerts }>(
		'/api/push/timers',
		{ schema: { body: schemaOf(TimerAlerts) } },
		async (req, reply) => {
			const viewer = req.raw.viewer;
			if (viewer && viewer.role !== 'guardian') return reply.code(403).send({ error: 'Alerts are for grown-ups' });
			if (!pusher) return reply.code(404).send({ error: 'Alerts are off on this server' });
			const { endpoint, recipeId, recipe, now, timers, alarmHere } = req.body;
			const memberId = viewer?.memberId ?? null;
			const key = JSON.stringify([memberId, endpoint, recipeId]);
			clear(key);
			const soon = timers.filter((t) => t.endsAt > now && t.endsAt - now <= TIMER_MOST);
			if (!soon.length) return reply.code(204).send();
			waiting.set(
				key,
				soon.map((t) => {
					const ring = setTimeout(() => {
						// Not to this device when it rings them as its own alarms.
						const devices = (db.prepare('SELECT * FROM push_devices').all() as DeviceRow[]).filter((d) =>
							d.endpoint === endpoint ? !alarmHere : !!memberId && d.member_id === memberId,
						);
						void sendOnce(
							db,
							pusher,
							devices,
							`timer:${t.id}:${t.endsAt}`,
							{
								title: `⏰ ${t.name} is done`,
								body: recipe || 'Cooking timer',
								url: '/#recipes',
								tag: `timer:${t.id}`,
							},
							app.log,
						);
					}, t.endsAt - now);
					ring.unref();
					return ring;
				}),
			);
			return reply.code(204).send();
		},
	);
}

/** Sends to one device, the browser's way or Apple's (with the app icon's number). */
async function deliver(db: DB, pusher: Pusher, d: DeviceRow, alert: Alert) {
	const to = JSON.parse(d.subscription) as Subscription | AppleDevice;
	if (!('token' in to)) return pusher.send(to, alert);
	if (!pusher.apple) throw new Error('Alerts to the app are off on this server');
	const badge = badgesFor(db, d.member_id, d.time_zone).total;
	await pusher.apple.send(to, { ...alert, badge });
	db.prepare('UPDATE push_devices SET badge = ? WHERE id = ?').run(badge, d.id);
}

/**
 * The app icon's number to each iPhone whose count has changed since it was last sent (ticked, done, seen,
 * come due without an alert, or over), quietly. `memberId`: only theirs. Run every minute, and after a change.
 */
export async function sendBadges(db: DB, pusher: Pusher, memberId?: string | null, log?: FastifyInstance['log']) {
	const apple = pusher.apple;
	if (!apple?.badge) return;
	for (const d of grownUpDevices(db)) {
		if (memberId !== undefined && d.member_id !== memberId) continue;
		if (!d.endpoint.startsWith('apple:')) continue;
		const badge = badgesFor(db, d.member_id, d.time_zone).total;
		if (badge === d.badge) continue;
		try {
			await apple.badge(JSON.parse(d.subscription) as AppleDevice, badge);
			db.prepare('UPDATE push_devices SET badge = ? WHERE id = ?').run(badge, d.id);
		} catch (err) {
			const status = (err as { statusCode?: number }).statusCode;
			if (status === 404 || status === 410) db.prepare('DELETE FROM push_devices WHERE id = ?').run(d.id);
			else log?.warn({ err, status }, 'A badge could not be sent');
		}
	}
}

export function registerPush(app: FastifyInstance, db: DB, pusher?: Pusher) {
	if (pusher) {
		let running = false;
		const timer = setInterval(() => {
			if (running) return;
			running = true;
			sendDue(db, pusher, new Date(), app.log)
				.then(() => sendBadges(db, pusher, undefined, app.log))
				.catch((err) => app.log.error(err))
				.finally(() => {
					running = false;
				});
		}, 60_000);
		timer.unref();
		app.addHook('onClose', async () => clearInterval(timer));
	}

	timerAlerts(app, db, pusher);

	app.get('/api/push/key', async (_req, reply) =>
		pusher
			? ({ publicKey: pusher.publicKey, apple: !!pusher.apple } satisfies PushKey)
			: reply.code(404).send({ error: 'Alerts are off on this server' }),
	);

	// Turn alerts on for this device (again is fine: it keeps the newest owner and time zone).
	app.post<{ Body: PushOn }>(
		'/api/push',
		{ schema: { body: schemaOf(PushOn, PUSH_ON_ONE_OF) } },
		async (req, reply) => {
			const viewer = req.raw.viewer;
			if (viewer && viewer.role !== 'guardian') return reply.code(403).send({ error: 'Alerts are for grown-ups' });
			const { subscription, apple, timeZone } = req.body;
			if (!pusher || (apple && !pusher.apple)) return reply.code(404).send({ error: 'Alerts are off on this server' });
			if (!realZone(timeZone)) return reply.code(400).send({ error: 'Unknown time zone' });
			// One of the two, by PUSH_ON_ONE_OF.
			const [endpoint, kept] = apple
				? [appleEndpoint(apple.token), { token: apple.token.toLowerCase(), sandbox: apple.sandbox }]
				: [subscription!.endpoint, { endpoint: subscription!.endpoint, keys: subscription!.keys }];
			db.prepare(
				`INSERT INTO push_devices (id, endpoint, subscription, member_id, time_zone) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (endpoint) DO UPDATE SET subscription = excluded.subscription, member_id = excluded.member_id, time_zone = excluded.time_zone`,
			).run(randomUUID(), endpoint, JSON.stringify(kept), viewer?.memberId ?? null, timeZone);
			return reply.code(204).send();
		},
	);

	// A test alert to this device, right away (Settings → Notifications), to see that alerts arrive.
	app.post<{ Body: z.infer<typeof PushOff> }>(
		'/api/push/test',
		{ schema: { body: schemaOf(PushOff) } },
		async (req, reply) => {
			const viewer = req.raw.viewer;
			const d = db.prepare('SELECT * FROM push_devices WHERE endpoint = ?').get(req.body.endpoint) as
				DeviceRow | undefined;
			if (!pusher || !d || (viewer && d.member_id !== viewer.memberId))
				return reply.code(404).send({ error: "Alerts aren't on for this device" });
			try {
				await deliver(db, pusher, d, {
					title: '🌱 Alerts are on',
					body: "This is how Sprig's reminders and time to leave will show here.",
					url: '/#settings',
					tag: 'test',
				});
			} catch (err) {
				const status = (err as { statusCode?: number }).statusCode;
				if (status === 404 || status === 410) {
					db.prepare('DELETE FROM push_devices WHERE id = ?').run(d.id);
					return reply.code(410).send({ error: 'This device stopped taking alerts. Turn them on again.' });
				}
				req.log.warn({ err, status }, 'A test alert could not be sent');
				return reply.code(502).send({ error: "The alert couldn't be sent. Try again in a minute." });
			}
			return reply.code(204).send();
		},
	);

	app.delete<{ Body: z.infer<typeof PushOff> }>(
		'/api/push',
		{ schema: { body: schemaOf(PushOff) } },
		async (req, reply) => {
			db.prepare('DELETE FROM push_devices WHERE endpoint = ?').run(req.body.endpoint);
			return reply.code(204).send();
		},
	);
}
