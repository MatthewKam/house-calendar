import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calendarApps, plainLink, type CalendarApps } from './calendarApps.ts';
import { openDb } from './db.ts';
import { sealer } from './secrets.ts';
import { household } from './testing.ts';
import type { HouseholdPlan } from './plans.ts';

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().replace(/[-:]|\.\d+/g, '');
const ics = (...events: [uid: string, title: string, inDays: number][]) =>
	[
		'BEGIN:VCALENDAR',
		...events.flatMap(([uid, title, n]) => [
			'BEGIN:VEVENT',
			`UID:${uid}`,
			`SUMMARY:${title}`,
			`DTSTART:${day(n)}`,
			'END:VEVENT',
		]),
		'END:VCALENDAR',
	].join('\r\n');

const LINK = 'webcal://api.example.com/team/s3cret.ics';
const HTTPS = 'https://api.example.com/team/s3cret.ics';
const NEW = { app: 'gamechanger', name: 'Baseball', link: LINK, timeZone: 'America/Los_Angeles', memberId: 'sam' };

let running: CalendarApps[] = [];
afterEach(() => {
	running.forEach((a) => a.stop());
	running = [];
});

function setup(plan?: HouseholdPlan) {
	const site: Record<string, string | number> = { [HTTPS]: ics(['g1', 'Game', 3], ['g0', 'Old game', -3]) };
	const logged: unknown[] = [];
	const note = (...a: unknown[]) => void logged.push(a);
	/** Waits before answering, when set. */
	const gate: { wait?: Promise<void>; reading: number } = { reading: 0 };
	const fetchImpl = (async (url: URL) => {
		gate.reading++;
		await gate.wait;
		const body = site[String(url)] ?? 404;
		return typeof body === 'number' ? new Response('', { status: body }) : new Response(body);
	}) as unknown as typeof fetch;
	const h = household([{ id: 'sam', name: 'Sam' }], { calendarApps: () => apps, plan });
	const apps: CalendarApps = calendarApps(h.db, {
		sealer: sealer(randomBytes(32)),
		log: { info: note, error: note },
		fetchImpl,
		resolve: async (host) => [{ address: host === 'home.example.com' ? '192.168.1.1' : '93.184.216.34' }],
	});
	running.push(apps);
	const events = () =>
		(h.db.prepare('SELECT title FROM events ORDER BY start').all() as { title: string }[]).map((e) => e.title);
	const synced = async (n: number) => vi.waitFor(() => expect(events()).toHaveLength(n));
	return { ...h, apps, site, gate, logged, events, synced };
}

describe('calendar apps', () => {
	it('links are fetched as https, and have to be links', () => {
		expect(plainLink(' WEBCAL://a.example.com/x.ics#y ')).toBe('https://a.example.com/x.ics');
		for (const bad of ['tigers', 'file:///etc/passwd', 'https://me:pw@example.com/x.ics'])
			expect(() => plainLink(bad), bad).toThrow();
	});

	it('looks first, then adds it for the person, read only, with the link kept to itself', async () => {
		const { call, db, synced, logged } = setup();
		const { link, timeZone } = NEW;
		expect(await call('POST', '/api/calendar-apps/check', { link, timeZone })).toEqual({
			status: 200,
			body: { name: null, upcoming: 1 },
		});
		expect(db.prepare('SELECT 1 FROM calendar_apps').all()).toEqual([]);
		const added = await call('POST', '/api/calendar-apps', NEW);
		expect(added.status).toBe(201);
		expect(added.body).toMatchObject({ app: 'gamechanger', name: 'Baseball', memberId: 'sam' });
		await synced(2);
		const list = await call('GET', '/api/calendar-apps');
		expect(list.body).toMatchObject({ limit: 15, apps: [{ upcoming: 1, lastError: null }] });
		const kept = JSON.stringify([db.prepare('SELECT * FROM calendar_apps').all(), list.body, added.body, logged]);
		expect(kept).not.toContain('s3cret');
		expect((await call('GET', '/api/calendars')).body).toMatchObject([{ provider: 'app', writable: false }]);
		expect(db.prepare('SELECT DISTINCT member_id FROM event_members').all()).toEqual([{ member_id: 'sam' }]);
		const id = db.prepare('SELECT id FROM events LIMIT 1').pluck().get() as string;
		const gone = await call('DELETE', `/api/events/${id}`);
		expect([gone.status, gone.body.error]).toEqual([409, expect.stringContaining('another app')]);
	});

	it('is added once, however its link is written', async () => {
		const { call } = setup();
		await call('POST', '/api/calendar-apps', NEW);
		const again = await call('POST', '/api/calendar-apps', { ...NEW, link: HTTPS });
		expect([again.status, again.body.error]).toEqual([400, 'That calendar is already added']);
	});

	it("doesn't reach into private addresses, or add what isn't a calendar", async () => {
		const { call, site, db } = setup();
		site['https://a.example.com/'] = '<html>Sign in</html>';
		for (const link of ['https://home.example.com/x.ics', 'https://a.example.com/', 'https://a.example.com/gone'])
			expect((await call('POST', '/api/calendar-apps', { ...NEW, link })).status, link).toBe(400);
		expect((await call('POST', '/api/calendar-apps', { ...NEW, timeZone: 'Moon/Base' })).status).toBe(400);
		expect(db.prepare('SELECT 1 FROM calendar_apps').all()).toEqual([]);
	});

	it("has the plan's number of apps: 5 on Free, 15 at most; two at once can't go over", async () => {
		const plan = (n: number): HouseholdPlan => ({
			now: () => null,
			ai: () => null,
			bytes: () => null,
			textures: () => null,
			apps: () => n,
		});
		const { call, site, gate } = setup(plan(1));
		let open!: () => void;
		gate.wait = new Promise((r) => (open = r));
		site['https://a.example.com/2'] = ics();
		const both = [
			call('POST', '/api/calendar-apps', NEW),
			call('POST', '/api/calendar-apps', { ...NEW, link: 'https://a.example.com/2' }),
		];
		// Both past the first check, and reading their links.
		await vi.waitFor(() => expect(gate.reading).toBe(2), 10_000);
		open();
		expect((await Promise.all(both)).map((r) => r.status).sort()).toEqual([201, 400]);
		const over = await call('POST', '/api/calendar-apps', { ...NEW, link: 'https://a.example.com/2' });
		expect([over.status, over.body.premium]).toEqual([402, true]);
	});

	it('keeps its events when the link stops working; a new link keeps what is known of the same event', async () => {
		const { call, db, site, synced, events } = setup();
		const { body } = await call('POST', '/api/calendar-apps', NEW);
		await synced(2);
		const g1 = db.prepare(`SELECT id, calendar_id FROM events WHERE title = 'Game'`).get();
		site[HTTPS] = 404;
		expect((await call('PATCH', `/api/calendar-apps/${body.id}`, { link: 'https://a.example.com/none' })).status).toBe(
			400,
		);
		expect(events()).toHaveLength(2);
		site['https://a.example.com/new'] = ics(['g1', 'Game (moved)', 4]);
		const changed = await call('PATCH', `/api/calendar-apps/${body.id}`, { link: 'https://a.example.com/new' });
		expect(changed.status).toBe(200);
		await synced(1);
		expect(db.prepare(`SELECT id, calendar_id FROM events`).get()).toEqual(g1);
	});

	it('says so when a link stops working, and its events stay', async () => {
		const { call, site, synced, events, apps, db } = setup();
		await call('POST', '/api/calendar-apps', NEW);
		await synced(2);
		site[HTTPS] = 404;
		vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
		try {
			await apps.now();
		} finally {
			vi.useRealTimers();
		}
		expect(apps.list()[0].lastError).toMatch(/link may have changed/);
		expect(events()).toHaveLength(2);
		expect(db.prepare('SELECT 1 FROM calendars').all().length).toBeGreaterThan(0);
	});

	it('is renamed and removed with its events, and a read under way brings nothing back', async () => {
		const { call, db, synced, apps, gate } = setup();
		const { body } = await call('POST', '/api/calendar-apps', NEW);
		await synced(2);
		await call('PATCH', `/api/calendar-apps/${body.id}`, { name: 'Tigers' });
		expect((await call('GET', '/api/calendars')).body[0].name).toBe('Tigers');
		const cal = apps.list()[0].calendarId;
		const alert = db.prepare('INSERT INTO event_alerts (member_id, key, minutes) VALUES (?, ?, 10)');
		alert.run('sam', `series:${cal}:g1`);
		alert.run('sam', 'series:local:other');
		let open!: () => void;
		gate.wait = new Promise((r) => (open = r));
		vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
		const pass = apps.now();
		vi.useRealTimers();
		expect((await call('DELETE', `/api/calendar-apps/${body.id}`)).status).toBe(204);
		open();
		await pass;
		expect(db.prepare(`SELECT 1 FROM calendars WHERE provider = 'app'`).all()).toEqual([]);
		expect(db.prepare('SELECT 1 FROM events').all()).toEqual([]);
		expect(db.prepare('SELECT key FROM event_alerts').all()).toEqual([{ key: 'series:local:other' }]);
		expect((await call('DELETE', `/api/calendar-apps/${body.id}`)).status).toBe(404);
	});

	it("stays when whose it is is removed, as no one's in particular", async () => {
		const { call, db, synced, apps } = setup();
		await call('POST', '/api/calendar-apps', NEW);
		await synced(2);
		db.prepare(`DELETE FROM members WHERE id = 'sam'`).run();
		expect(apps.list()).toMatchObject([{ memberId: null, upcoming: 1 }]);
	});

	it('reads only so many links an hour', async () => {
		const { call } = setup();
		const { link, timeZone } = NEW;
		let last = 200;
		for (let i = 0; i < 31; i++) last = (await call('POST', '/api/calendar-apps/check', { link, timeZone })).status;
		expect(last).toBe(429);
	});

	it("is a guardian's to change", async () => {
		const { app } = setup();
		const { link, timeZone } = NEW;
		const viewer = { parent: false, role: 'kid', memberId: 'sam', stillParent: () => {} };
		app.addHook('onRequest', async (req) => void Object.assign(req.raw, { viewer }));
		for (const [method, url, payload] of [
			['POST', '/api/calendar-apps/check', { link, timeZone }],
			['POST', '/api/calendar-apps', NEW],
			['PATCH', '/api/calendar-apps/x', { name: 'Y' }],
			['DELETE', '/api/calendar-apps/x', undefined],
		] as const)
			expect((await app.inject({ method, url, payload })).statusCode, `${method} ${url}`).toBe(403);
	});

	it('the upgrade keeps every calendar, event and what hangs off them', () => {
		const dir = mkdtempSync(join(tmpdir(), 'sprig-apps-'));
		const file = join(dir, 'calendar.db');
		const old = openDb(file, 89);
		old.exec(`
			INSERT INTO members (id, name, color) VALUES ('sam', 'Sam', '#000000');
			INSERT INTO calendars (id, provider, remote_id, name, member_id, hidden, color, writable, source, visibility, account)
				VALUES ('g', 'google', 'r', 'Work', 'sam', 1, '#112233', 0, 'google:1', 'busy', 'Gmail');
			INSERT INTO events (id, calendar_id, title, start, end) VALUES ('e', 'g', 'Meeting', '2030-01-01', '2030-01-02'),
				('l', 'local', 'Dinner', '2030-01-01', '2030-01-02');
			INSERT INTO event_members (event_id, member_id) VALUES ('e', 'sam');`);
		const all = (db: typeof old) =>
			['calendars', 'events', 'event_members'].map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all());
		const before = all(old);
		old.close();
		const db = openDb(file);
		expect(all(db)).toEqual(before);
		expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
		expect(db.pragma('foreign_key_check')).toEqual([]);
		db.prepare(`DELETE FROM calendars WHERE id = 'g'`).run();
		expect(db.prepare('SELECT id FROM events').all()).toEqual([{ id: 'l' }]);
		db.close();
		rmSync(dir, { recursive: true, force: true });
	});
});
