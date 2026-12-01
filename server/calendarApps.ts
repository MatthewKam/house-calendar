import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DB } from './db.ts';
import { Plain } from './aiProblem.ts';
import { applyPeople } from './people.ts';
import { readFeed } from './providers/feed.ts';
import { realZone } from './providers/repeat.ts';
import type { CalendarSource } from './providers/types.ts';
import { BadAnswer, dnsResolve, fetchPublic, publicFetch, type Resolve } from './publicFetch.ts';
import { memberExists, schemaOf } from './schemas.ts';
import type { Sealer } from './secrets.ts';
import { createSync, syncWindow } from './sync.ts';
import { PLANS } from '../shared/plans.ts';
import {
	AppCheck,
	AppPatch,
	NewApp,
	type AppFound,
	type AppKind,
	type CalendarApp,
	type CalendarAppList,
} from '../shared/calendarApps.ts';

// Other apps synced into the calendar (GameChanger, a school's): each by its calendar link, read now and
// then. One way, from the app into Sprig. The link lets whoever has it read the schedule, so it's kept
// encrypted, never sent back to the app and never logged.

const MAX_BYTES = 2_000_000;
/** How often each is read. */
const EVERY_MS = 30 * 60_000;
/** Opening Sprig reads them at most this often: it's someone else's site. */
const OPEN_GAP_MS = 10 * 60_000;
/** Links read for someone adding them, per household per hour. */
const CHECKS_PER_HOUR = 30;

interface AppRow {
	id: string;
	app: AppKind;
	name: string;
	link: string;
	time_zone: string;
}

/** A link as it's fetched: webcal:// is https://. */
export function plainLink(link: string) {
	let url: URL;
	try {
		url = new URL(link.trim().replace(/^webcals?:/i, 'https:'));
	} catch {
		throw new Plain("That isn't a link. Copy it from the app again.");
	}
	if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password)
		throw new Plain("That isn't a calendar link");
	url.hash = '';
	return url.href;
}

type Log = Parameters<ReturnType<typeof createSync>['start']>[0];

export function calendarApps(
	db: DB,
	opts: {
		sealer: Sealer;
		log: Log;
		/** How links are fetched and their sites found (replaced in tests). */
		fetchImpl?: typeof fetch;
		resolve?: Resolve;
	},
) {
	const { sealer, log, fetchImpl = publicFetch, resolve = dnsResolve } = opts;
	const syncs = new Map<string, ReturnType<typeof createSync>>();
	const rows = () => db.prepare('SELECT * FROM calendar_apps ORDER BY created_at, rowid').all() as AppRow[];
	const rowOf = (id: string) => db.prepare('SELECT * FROM calendar_apps WHERE id = ?').get(id) as AppRow | undefined;
	const keyOf = (id: string) => `app:${id}`;

	async function load(link: string) {
		try {
			const got = await fetchPublic(link, fetchImpl, MAX_BYTES, resolve, 'Mozilla/5.0 (Sprig calendar reader)');
			return got.body.toString('utf8');
		} catch (err) {
			if (err instanceof BadAnswer) throw new Plain("The app didn't give its calendar. The link may have changed.");
			if (err instanceof Plain) throw err;
			// (Whatever else went wrong could have the link in it.)
			throw new Plain("Couldn't read that link");
		}
	}

	/** `ics`: read already, for the first pass. */
	function source(row: AppRow, ics?: string): CalendarSource {
		let body: string | undefined;
		return {
			id: 'app',
			key: keyOf(row.id),
			async listCalendars() {
				body = ics ?? (await load(sealer.open(row.link)));
				ics = undefined;
				// Removed, or given a new link, while it was read: this one's calendar mustn't come back.
				if (rowOf(row.id)?.link !== row.link) throw new Plain('That calendar was changed');
				// Its name as it is now: renaming doesn't wait for a pass.
				return [{ remoteId: row.id, name: rowOf(row.id)?.name ?? row.name, writable: false }];
			},
			async fetchRange(_id, from, to) {
				const text = body ?? '';
				body = undefined;
				return readFeed(text, from, to, row.time_zone).events;
			},
		};
	}

	function start(row: AppRow, ics?: string) {
		syncs.get(row.id)?.stop();
		const sync = createSync(db, source(row, ics), EVERY_MS);
		syncs.set(row.id, sync);
		return sync.start(log);
	}

	const upcomingIn = db.prepare(
		'SELECT COUNT(DISTINCT COALESCE(series_id, id)) FROM events WHERE calendar_id = ? AND end >= ?',
	);
	const calendarOf = (id: string) =>
		db.prepare(`SELECT id, member_id FROM calendars WHERE provider = 'app' AND remote_id = ?`).get(id) as
			{ id: string; member_id: string | null } | undefined;

	function show(row: AppRow): CalendarApp {
		const cal = calendarOf(row.id);
		const status = syncs.get(row.id)?.status;
		return {
			id: row.id,
			app: row.app,
			name: row.name,
			calendarId: cal?.id ?? null,
			memberId: cal?.member_id ?? null,
			lastSuccess: status?.lastSuccess ?? null,
			lastError: status?.lastError ?? null,
			upcoming: cal ? (upcomingIn.pluck().get(cal.id, new Date().toISOString()) as number) : 0,
		};
	}

	async function look(link: string, timeZone: string) {
		const ics = await load(plainLink(link));
		const { from, to } = syncWindow();
		const { name, events } = readFeed(ics, from, to, timeZone);
		const now = new Date().toISOString();
		const coming = events.filter((e) => e.end >= now).map((e) => e.remoteId.split('#')[0]);
		return { ics, found: { name, upcoming: new Set(coming).size } satisfies AppFound };
	}

	/** Another app already has this link. */
	function taken(link: string, but?: string) {
		return rows().some((r) => {
			if (r.id === but) return false;
			try {
				return sealer.open(r.link) === link;
			} catch {
				return false;
			}
		});
	}
	const ALREADY = 'That calendar is already added';

	for (const row of rows()) void start(row);

	return {
		list: () => rows().map(show),
		async check(link: string, timeZone: string) {
			if (taken(plainLink(link))) throw new Plain(ALREADY);
			return (await look(link, timeZone)).found;
		},
		/** `full`: asked again once the link's been read, so two added at once can't go over. */
		async add(a: NewApp, full: () => string | null) {
			const { ics } = await look(a.link, a.timeZone);
			const link = plainLink(a.link);
			if (taken(link)) throw new Plain(ALREADY);
			const problem = full();
			if (problem) throw new Plain(problem);
			const id = randomUUID();
			db.transaction(() => {
				db.prepare('INSERT INTO calendar_apps (id, app, name, link, time_zone) VALUES (?, ?, ?, ?, ?)').run(
					id,
					a.app,
					a.name.trim(),
					sealer.seal(link),
					a.timeZone,
				);
				// Its calendar now, so whose it is is known before the first pass.
				db.prepare(
					`INSERT INTO calendars (id, provider, source, remote_id, name, writable, member_id) VALUES (?, 'app', ?, ?, ?, 0, ?)`,
				).run(
					randomUUID(),
					keyOf(id),
					id,
					a.name.trim(),
					// (They could have been removed while the link was read.)
					a.memberId && memberExists(db, a.memberId) ? a.memberId : null,
				);
			})();
			await start(rowOf(id)!, ics);
			return show(rowOf(id)!);
		},
		/** null: no such app. A new link's events take the old one's place, keeping what's known by each one's id. */
		async change(id: string, p: AppPatch) {
			const row = rowOf(id);
			if (!row) return null;
			let ics: string | undefined;
			let link: string | undefined;
			if (p.link !== undefined) {
				link = plainLink(p.link);
				if (taken(link, id)) throw new Plain(ALREADY);
				ics = (await look(link, row.time_zone)).ics;
				// Removed, or added elsewhere, while it was read.
				if (!rowOf(id)) return null;
				if (taken(link, id)) throw new Plain(ALREADY);
			}
			db.transaction(() => {
				if (link !== undefined) db.prepare('UPDATE calendar_apps SET link = ? WHERE id = ?').run(sealer.seal(link), id);
				if (p.name !== undefined) {
					db.prepare('UPDATE calendar_apps SET name = ? WHERE id = ?').run(p.name.trim(), id);
					db.prepare(`UPDATE calendars SET name = ? WHERE provider = 'app' AND remote_id = ?`).run(p.name.trim(), id);
				}
			})();
			if (ics !== undefined) await start(rowOf(id)!, ics);
			const now = rowOf(id);
			return now ? show(now) : null;
		},
		remove(id: string) {
			if (!rowOf(id)) return false;
			syncs.get(id)?.stop();
			syncs.delete(id);
			const calendar = calendarOf(id)?.id;
			db.transaction(() => {
				// Its events' alerts and reminders are by key, so they don't go with the calendar by themselves.
				for (const table of calendar ? ['event_alerts', 'special_reminders'] : [])
					db.prepare(`DELETE FROM ${table} WHERE key LIKE ?`).run(`series:${calendar}:%`);
				db.prepare('DELETE FROM calendar_apps WHERE id = ?').run(id);
				db.prepare(`DELETE FROM calendars WHERE provider = 'app' AND remote_id = ?`).run(id);
				applyPeople(db);
			})();
			return true;
		},
		/** Someone opened Sprig: reads those that haven't been in a while. */
		now: () => Promise.all([...syncs.values()].map((s) => s.now(OPEN_GAP_MS))).then(() => {}),
		stop() {
			for (const s of syncs.values()) s.stop();
			syncs.clear();
		},
	};
}
export type CalendarApps = ReturnType<typeof calendarApps>;

export function registerCalendarApps(
	app: FastifyInstance,
	db: DB,
	/** (Asked each time: it's started once the app's logger exists.) */
	apps: () => CalendarApps,
	planLimit?: () => number | null,
) {
	// Without plans, everyone has the most any plan has, so there's always a limit.
	const limit = () => planLimit?.() ?? PLANS.premium.apps;
	const full = () =>
		apps().list().length >= limit()
			? `Your family has ${limit()} apps, the most it can. Remove one to add another.`
			: null;

	let checks: number[] = [];
	/** Reads a link for them: only so many, and its problems in plain words. */
	async function reading<T>(req: FastifyRequest, reply: FastifyReply, work: () => Promise<T>) {
		const hour = Date.now() - 3_600_000;
		checks = checks.filter((t) => t > hour);
		if (checks.length >= CHECKS_PER_HOUR)
			return reply.code(429).send({ error: 'That was a lot of links. Try again in an hour.' });
		checks.push(Date.now());
		try {
			return await work();
		} catch (err) {
			if (err instanceof Plain) return reply.code(400).send({ error: err.message });
			throw err;
		}
	}
	const zoneProblem = (zone: string) => (realZone(zone) ? null : 'Unknown time zone');

	app.get('/api/calendar-apps', async (): Promise<CalendarAppList> => ({ apps: apps().list(), limit: limit() }));

	app.post<{ Body: AppCheck }>(
		'/api/calendar-apps/check',
		{ schema: { body: schemaOf(AppCheck) } },
		async (req, reply) => {
			const problem = zoneProblem(req.body.timeZone);
			if (problem) return reply.code(400).send({ error: problem });
			return reading(req, reply, () => apps().check(req.body.link, req.body.timeZone));
		},
	);

	app.post<{ Body: NewApp }>('/api/calendar-apps', { schema: { body: schemaOf(NewApp) } }, async (req, reply) => {
		const { memberId, name, timeZone } = req.body;
		const problem = zoneProblem(timeZone) ?? (name.trim() ? null : 'Give it a name');
		if (problem) return reply.code(400).send({ error: problem });
		if (memberId && !memberExists(db, memberId)) return reply.code(400).send({ error: 'Unknown member' });
		const why = full();
		// premium: the app offers the plans, when one has more.
		if (why) return reply.code(402).send({ error: why, premium: limit() < PLANS.premium.apps });
		return reading(req, reply, async () => {
			const made = await apps().add(req.body, full);
			reply.code(201);
			return made;
		});
	});

	app.patch<{ Params: { id: string }; Body: AppPatch }>(
		'/api/calendar-apps/:id',
		{ schema: { body: schemaOf(AppPatch, { minProperties: 1 }) } },
		async (req, reply) => {
			if (req.body.name !== undefined && !req.body.name.trim())
				return reply.code(400).send({ error: 'Give it a name' });
			const change = async () =>
				(await apps().change(req.params.id, req.body)) ?? reply.code(404).send({ error: 'Not found' });
			return req.body.link === undefined ? change() : reading(req, reply, change);
		},
	);

	app.delete<{ Params: { id: string } }>('/api/calendar-apps/:id', async (req, reply) =>
		apps().remove(req.params.id) ? reply.code(204).send() : reply.code(404).send({ error: 'Not found' }),
	);
}
