import { describe, expect, it } from 'vitest';
import { openDb, type DB } from './db.ts';
import { buildApp } from './app.ts';
import { syncOnce } from './sync.ts';
import { pushOutbox, SEND_AFTER_MS } from './outbox.ts';
import { expandCalendarData } from './providers/ical.ts';
import { currentDetails } from './providers/icalEdit.ts';
import type { CalendarSource, CalendarWriter } from './providers/types.ts';

const CAL = 'https://p1.icloud.com/home/';
const DENTIST = `${CAL}dentist.ics`;
const SOCCER = `${CAL}soccer.ics`;
const ics = (...lines: string[]) =>
	['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//test//EN', ...lines, 'END:VCALENDAR'].join('\r\n');

/** A pretend iCloud calendar: resources with etags, read and written the way CalDAV does. */
function fakeICloud() {
	let version = 0;
	const store = new Map<string, { data: string; etag: string }>();
	const put = (href: string, data: string) => store.set(href, { data, etag: `"${++version}"` });
	put(
		DENTIST,
		ics('BEGIN:VEVENT', 'UID:d', 'SUMMARY:Dentist', 'DTSTART:20261006T160000Z', 'DTEND:20261006T170000Z', 'END:VEVENT'),
	);
	put(
		SOCCER,
		ics(
			'BEGIN:VEVENT',
			'UID:s',
			'SUMMARY:Soccer',
			'DTSTART:20261006T230000Z',
			'DTEND:20261007T000000Z',
			'RRULE:FREQ=WEEKLY;COUNT=4',
			'END:VEVENT',
		),
	);
	const net = { down: false, raceOnce: false };
	const source: CalendarSource & CalendarWriter = {
		id: 'icloud',
		// Home, plus any other calendar a test puts an event in.
		listCalendars: async () =>
			[...new Set([CAL, ...[...store.keys()].map((h) => h.slice(0, h.lastIndexOf('/') + 1))])].map((remoteId) => ({
				remoteId,
				name: remoteId === CAL ? 'Home' : 'Family',
			})),
		fetchRange: async (cal, from, to) =>
			[...store]
				.filter(([href]) => href.startsWith(cal) && !href.slice(cal.length).includes('/'))
				.flatMap(([href, r]) => expandCalendarData(r.data, href, r.etag, from, to)),
		getEvent: async (href) => {
			if (net.down) throw new Error('fetch failed');
			return store.get(href) ?? null;
		},
		writeEvent: async (href, etag, data) => {
			if (net.down) throw new Error('fetch failed');
			// Someone saves on their phone just before we do, once.
			if (net.raceOnce) {
				net.raceOnce = false;
				put(href, store.get(href)!.data);
			}
			// No etag: create, only if nothing is there yet (If-None-Match: *).
			if (!etag && data !== null) {
				if (store.has(href)) return false;
				put(href, data);
				return true;
			}
			if (store.get(href)?.etag !== etag) return false;
			if (data === null) store.delete(href);
			else put(href, data);
			return true;
		},
	};
	return { store, put, net, source };
}

async function setup() {
	const db = openDb(':memory:');
	const cloud = fakeICloud();
	const now = new Date('2026-10-05T12:00:00Z');
	await syncOnce(db, cloud.source, now);
	const app = buildApp(db, { syncedEdits: { soon: () => {} } });
	const events = async () =>
		(
			await app.inject({
				url: '/api/events?from=2026-10-01T00:00:00Z&to=2026-11-01T00:00:00Z&fromDay=2026-10-01&toDay=2026-11-01',
			})
		).json() as { id: string; title: string; start: string; syncState: string; repeats: boolean }[];
	const later = () => new Date(Date.now() + SEND_AFTER_MS + 1000);
	const send = () => pushOutbox(db, cloud.source, later());
	return { db, app, cloud, events, send, resync: () => syncOnce(db, cloud.source, now) };
}

const titleIn = (db: DB) =>
	(db.prepare(`SELECT title FROM events WHERE remote_id = ?`).get(DENTIST) as { title: string }).title;

describe('editing iCloud events from the wall', () => {
	it('shows an edit at once, sends it after the Undo window, then it comes back from iCloud', async () => {
		const { app, cloud, events, send, resync, db } = await setup();
		const dentist = (await events()).find((e) => e.title === 'Dentist')!;
		const res = await app.inject({
			method: 'PATCH',
			url: `/api/events/${dentist.id}`,
			payload: { title: 'Dentist (Dr. Lee)', location: '1 Main St' },
		});
		expect(res.json()).toMatchObject({
			title: 'Dentist (Dr. Lee)',
			syncState: 'pending_update',
			location: '1 Main St',
		});
		// Not before the Undo window.
		expect(await pushOutbox(db, cloud.source, new Date())).toEqual({ sent: 0, conflicts: 0, failed: 0 });
		expect(await send()).toEqual({ sent: 1, conflicts: 0, failed: 0 });
		expect(currentDetails(cloud.store.get(DENTIST)!.data, DENTIST, DENTIST)).toMatchObject({
			title: 'Dentist (Dr. Lee)',
			location: '1 Main St',
		});
		await resync();
		expect((await events()).find((e) => e.id === dentist.id)).toMatchObject({
			title: 'Dentist (Dr. Lee)',
			syncState: 'synced',
		});
		expect(titleIn(db)).toBe('Dentist (Dr. Lee)');
	});

	it('keeps an edit on the wall while offline and sends it when iCloud is back', async () => {
		const { app, cloud, events, send, resync } = await setup();
		const dentist = (await events()).find((e) => e.title === 'Dentist')!;
		await app.inject({
			method: 'PATCH',
			url: `/api/events/${dentist.id}`,
			payload: { start: '2026-10-06T18:00:00.000Z', end: '2026-10-06T19:00:00.000Z', allDay: false },
		});
		cloud.net.down = true;
		expect(await send()).toMatchObject({ failed: 1 });
		expect((await app.inject({ url: '/api/outbox' })).json()).toMatchObject({
			pending: 1,
			lastError: 'fetch failed',
			conflicts: [],
		});
		// A sync (with the old version) doesn't undo the waiting edit on screen.
		await resync();
		expect((await events()).find((e) => e.id === dentist.id)).toMatchObject({
			start: '2026-10-06T18:00:00.000Z',
			syncState: 'pending_update',
		});
		cloud.net.down = false;
		expect(await send()).toMatchObject({ sent: 1 });
		expect(currentDetails(cloud.store.get(DENTIST)!.data, DENTIST, DENTIST)?.start).toBe('2026-10-06T18:00:00.000Z');
	});

	it('asks which version to keep when the same detail changed on a phone meanwhile', async () => {
		const { app, cloud, events, send, db } = await setup();
		const dentist = (await events()).find((e) => e.title === 'Dentist')!;
		await app.inject({ method: 'PATCH', url: `/api/events/${dentist.id}`, payload: { title: 'Dentist (wall)' } });
		cloud.put(DENTIST, cloud.store.get(DENTIST)!.data.replace('SUMMARY:Dentist', 'SUMMARY:Dentist (phone)'));
		expect(await send()).toMatchObject({ conflicts: 1 });
		const status = (await app.inject({ url: '/api/outbox' })).json();
		expect(status.conflicts).toEqual([
			expect.objectContaining({
				mine: expect.objectContaining({ title: 'Dentist (wall)' }),
				theirs: expect.objectContaining({ title: 'Dentist (phone)' }),
			}),
		]);
		// Use iCloud's: the wall shows the phone's version and nothing is sent.
		await app.inject({
			method: 'POST',
			url: `/api/outbox/${status.conflicts[0].id}/resolve`,
			payload: { keep: 'theirs' },
		});
		expect(titleIn(db)).toBe('Dentist (phone)');
		expect(await send()).toMatchObject({ sent: 0 });

		// Keep mine: sent over the phone's version.
		await app.inject({ method: 'PATCH', url: `/api/events/${dentist.id}`, payload: { title: 'Dentist (wall again)' } });
		cloud.put(
			DENTIST,
			cloud.store.get(DENTIST)!.data.replace('SUMMARY:Dentist (phone)', 'SUMMARY:Dentist (phone again)'),
		);
		await send();
		const again = (await app.inject({ url: '/api/outbox' })).json();
		await app.inject({
			method: 'POST',
			url: `/api/outbox/${again.conflicts[0].id}/resolve`,
			payload: { keep: 'mine' },
		});
		expect(await send()).toMatchObject({ sent: 1 });
		expect(currentDetails(cloud.store.get(DENTIST)!.data, DENTIST, DENTIST)?.title).toBe('Dentist (wall again)');
	});

	it('sends an edit when the phone changed something else (and retries if iCloud changes mid-save)', async () => {
		const { app, cloud, events, send } = await setup();
		const dentist = (await events()).find((e) => e.title === 'Dentist')!;
		await app.inject({ method: 'PATCH', url: `/api/events/${dentist.id}`, payload: { title: 'Dentist (wall)' } });
		cloud.put(DENTIST, cloud.store.get(DENTIST)!.data.replace('END:VEVENT', 'LOCATION:Phone St\r\nEND:VEVENT'));
		cloud.net.raceOnce = true;
		expect(await send()).toMatchObject({ sent: 1 });
		expect(currentDetails(cloud.store.get(DENTIST)!.data, DENTIST, DENTIST)).toMatchObject({
			title: 'Dentist (wall)',
			location: 'Phone St',
		});
	});

	it('deletes one day of a repeating event, with Undo before it is sent', async () => {
		const { app, cloud, events, send, resync } = await setup();
		const soccer = (await events()).filter((e) => e.title === 'Soccer');
		expect(soccer).toHaveLength(4);
		expect(soccer[1].repeats).toBe(true);
		await app.inject({ method: 'DELETE', url: `/api/events/${soccer[1].id}` });
		expect((await events()).filter((e) => e.title === 'Soccer')).toHaveLength(3);
		// Undo brings it back and nothing is sent.
		await app.inject({ method: 'POST', url: `/api/events/${soccer[1].id}/restore` });
		expect((await events()).filter((e) => e.title === 'Soccer')).toHaveLength(4);
		expect(await send()).toMatchObject({ sent: 0 });

		await app.inject({ method: 'DELETE', url: `/api/events/${soccer[1].id}` });
		expect(await send()).toMatchObject({ sent: 1 });
		await resync();
		expect((await events()).filter((e) => e.title === 'Soccer').map((e) => e.start)).toEqual([
			soccer[0].start,
			soccer[2].start,
			soccer[3].start,
		]);
		expect(cloud.store.get(SOCCER)!.data).toContain('EXDATE');
	});

	it('stays read-only without a calendar service that takes edits', async () => {
		const { db, cloud } = await setup();
		void cloud;
		const app = buildApp(db);
		const id = (db.prepare(`SELECT id FROM events WHERE remote_id = ?`).get(DENTIST) as { id: string }).id;
		expect((await app.inject({ method: 'PATCH', url: `/api/events/${id}`, payload: { title: 'X' } })).statusCode).toBe(
			409,
		);
	});
});

describe('adding iCloud events from the wall', () => {
	it('shows a new event at once, creates it in iCloud after Undo, and keeps it the same event', async () => {
		const { app, cloud, events, send, resync, db } = await setup();
		const cal = (db.prepare(`SELECT id FROM calendars`).get() as { id: string }).id;
		const res = await app.inject({
			method: 'POST',
			url: '/api/events',
			payload: {
				title: 'Piano recital',
				allDay: false,
				start: '2026-10-09T01:00:00.000Z',
				end: '2026-10-09T02:00:00.000Z',
				location: 'Hall',
				calendarId: cal,
			},
		});
		expect(res.statusCode).toBe(201);
		const made = res.json();
		expect(made).toMatchObject({ title: 'Piano recital', calendarId: cal, syncState: 'pending_create' });
		// Still shown after a sync that doesn't have it yet.
		await resync();
		expect((await events()).find((e) => e.id === made.id)).toMatchObject({ syncState: 'pending_create' });
		// Renamed before it's sent: created with the new name.
		await app.inject({ method: 'PATCH', url: `/api/events/${made.id}`, payload: { title: 'Piano recital (Riley)' } });
		expect(await send()).toMatchObject({ sent: 1 });
		const created = [...cloud.store.entries()].find(([, r]) => r.data.includes('Piano recital'))!;
		expect(created[0].startsWith(CAL)).toBe(true);
		expect(currentDetails(created[1].data, created[0], created[0])).toMatchObject({
			title: 'Piano recital (Riley)',
			location: 'Hall',
		});
		await resync();
		expect((await events()).find((e) => e.id === made.id)).toMatchObject({
			title: 'Piano recital (Riley)',
			syncState: 'synced',
		});
	});

	it('never sends a new event deleted before the Undo window ends, and Undo brings it back', async () => {
		const { app, cloud, events, send, db } = await setup();
		const cal = (db.prepare(`SELECT id FROM calendars`).get() as { id: string }).id;
		const made = (
			await app.inject({
				method: 'POST',
				url: '/api/events',
				payload: {
					title: 'Oops',
					allDay: true,
					start: '2026-10-10',
					end: '2026-10-11',
					calendarId: cal,
				},
			})
		).json();
		await app.inject({ method: 'DELETE', url: `/api/events/${made.id}` });
		expect((await events()).some((e) => e.id === made.id)).toBe(false);
		await app.inject({ method: 'POST', url: `/api/events/${made.id}/restore` });
		expect((await events()).find((e) => e.id === made.id)).toMatchObject({
			title: 'Oops',
			syncState: 'pending_create',
		});
		await app.inject({ method: 'DELETE', url: `/api/events/${made.id}` });
		await send();
		expect([...cloud.store.values()].some((r) => r.data.includes('Oops'))).toBe(false);
	});

	it("sends a new event's notes to iCloud and keeps its flyer here, both through syncs", async () => {
		const { app, cloud, events, send, resync, db } = await setup();
		const cal = (db.prepare(`SELECT id FROM calendars`).get() as { id: string }).id;
		db.prepare(`INSERT INTO photos (id, width, height, flyer) VALUES ('flyer1', 800, 600, 1)`).run();
		const made = (
			await app.inject({
				method: 'POST',
				url: '/api/events',
				payload: {
					title: 'Book fair',
					allDay: true,
					start: '2026-10-15',
					end: '2026-10-16',
					calendarId: cal,
					notes: 'Bring $10',
					photoId: 'flyer1',
				},
			})
		).json();
		expect(made).toMatchObject({
			notes: 'Bring $10',
			photoUrl: '/api/photos/flyer1/full',
			syncState: 'pending_create',
		});
		await send();
		const [href, created] = [...cloud.store.entries()].find(([, r]) => r.data.includes('Book fair'))!;
		expect(currentDetails(created.data, href, href)).toMatchObject({ notes: 'Bring $10' });
		await resync();
		const shown = () =>
			events().then(
				(all) => all.find((e) => e.id === made.id) as unknown as { notes: string | null; photoUrl: string | null },
			);
		expect(await shown()).toMatchObject({ notes: 'Bring $10', photoUrl: '/api/photos/flyer1/full' });

		// Notes changed on a phone come back; changed here, they're sent.
		cloud.put(href, created.data.replace('Bring $10', 'Bring $12'));
		await resync();
		expect(await shown()).toMatchObject({ notes: 'Bring $12' });
		await app.inject({ method: 'PATCH', url: `/api/events/${made.id}`, payload: { notes: 'Bring $15' } });
		await send();
		expect(currentDetails(cloud.store.get(href)!.data, href, href)).toMatchObject({ notes: 'Bring $15' });
		// The flyer can be taken off.
		await app.inject({ method: 'PATCH', url: `/api/events/${made.id}`, payload: { photoId: null } });
		expect((await shown()).photoUrl).toBeNull();
	});

	it('only adds to calendars that take changes', async () => {
		const { app, db } = await setup();
		const cal = (db.prepare(`SELECT id FROM calendars`).get() as { id: string }).id;
		db.prepare('UPDATE calendars SET writable = 0').run();
		const res = await app.inject({
			method: 'POST',
			url: '/api/events',
			payload: {
				title: 'X',
				allDay: true,
				start: '2026-10-10',
				end: '2026-10-11',
				calendarId: cal,
			},
		});
		expect(res.statusCode).toBe(409);
	});
});

describe('adding an event and taking it back', () => {
	const add = (app: Awaited<ReturnType<typeof setup>>['app'], cal: string, title: string) =>
		app
			.inject({
				method: 'POST',
				url: '/api/events',
				payload: {
					title,
					allDay: false,
					start: '2026-10-09T01:00:00.000Z',
					end: '2026-10-09T02:00:00.000Z',
					calendarId: cal,
				},
			})
			.then((r) => r.json() as { id: string });
	const inCloud = (cloud: ReturnType<typeof fakeICloud>, title: string) =>
		[...cloud.store.values()].some((r) => r.data.includes(`SUMMARY:${title}`));

	it('sends a new event straight away, and its Undo straight away too', async () => {
		const { app, cloud, db, resync } = await setup();
		const cal = (db.prepare(`SELECT id FROM calendars`).get() as { id: string }).id;
		const made = await add(app, cal, 'Swim');
		// No waiting for the Undo window.
		expect(await pushOutbox(db, cloud.source, new Date())).toMatchObject({ sent: 1 });
		expect(inCloud(cloud, 'Swim')).toBe(true);
		await resync();
		await app.inject({ method: 'DELETE', url: `/api/events/${made.id}?undo=1` });
		expect(await pushOutbox(db, cloud.source, new Date())).toMatchObject({ sent: 1 });
		expect(inCloud(cloud, 'Swim')).toBe(false);
	});

	it('still deletes it when Undo comes while it is on its way', async () => {
		const { app, cloud, db } = await setup();
		const cal = (db.prepare(`SELECT id FROM calendars`).get() as { id: string }).id;
		const made = await add(app, cal, 'Swim');
		// Undo pressed while the new event is being written.
		const write = cloud.source.writeEvent;
		cloud.source.writeEvent = async (href, etag, data) => {
			const ok = await write(href, etag, data);
			cloud.source.writeEvent = write;
			await app.inject({ method: 'DELETE', url: `/api/events/${made.id}?undo=1` });
			return ok;
		};
		await pushOutbox(db, cloud.source, new Date());
		expect(inCloud(cloud, 'Swim')).toBe(true);
		// The delete is still waiting, and goes next.
		expect(await pushOutbox(db, cloud.source, new Date())).toMatchObject({ sent: 1 });
		expect(inCloud(cloud, 'Swim')).toBe(false);
	});

	it('keeps a change made while it is on its way', async () => {
		const { app, cloud, db } = await setup();
		const cal = (db.prepare(`SELECT id FROM calendars`).get() as { id: string }).id;
		const made = await add(app, cal, 'Swim');
		const write = cloud.source.writeEvent;
		cloud.source.writeEvent = async (href, etag, data) => {
			const ok = await write(href, etag, data);
			cloud.source.writeEvent = write;
			await app.inject({ method: 'PATCH', url: `/api/events/${made.id}`, payload: { title: 'Swim lesson' } });
			return ok;
		};
		await pushOutbox(db, cloud.source, new Date());
		expect(await pushOutbox(db, cloud.source, new Date(Date.now() + SEND_AFTER_MS + 1000))).toMatchObject({
			sent: 1,
			conflicts: 0,
		});
		expect(inCloud(cloud, 'Swim lesson')).toBe(true);
	});
});

describe('repeating events and copies', () => {
	it('changes every day of a repeating event when asked, and deletes all of it with Undo', async () => {
		const { app, cloud, events, send, resync } = await setup();
		const soccer = (await events()).filter((e) => e.title === 'Soccer');
		// Every day: renamed and an hour later.
		const later = (iso: string) => new Date(Date.parse(iso) + 3_600_000).toISOString();
		await app.inject({
			method: 'PATCH',
			url: `/api/events/${soccer[1].id}`,
			payload: {
				scope: 'all',
				title: 'Soccer practice',
				start: later(soccer[1].start),
				end: later((soccer[1] as any).end),
			},
		});
		const shown = (await events()).filter((e) => e.title === 'Soccer practice');
		expect(shown.map((e) => e.start)).toEqual(soccer.map((e) => later(e.start)));
		expect(await send()).toMatchObject({ sent: 1 });
		await resync();
		expect((await events()).filter((e) => e.title === 'Soccer practice').map((e) => [e.start, e.syncState])).toEqual(
			soccer.map((e) => [later(e.start), 'synced']),
		);

		// Delete every day, Undo, then delete for real.
		const any = (await events()).find((e) => e.title === 'Soccer practice')!;
		await app.inject({ method: 'DELETE', url: `/api/events/${any.id}?scope=all` });
		expect((await events()).some((e) => e.title === 'Soccer practice')).toBe(false);
		await app.inject({ method: 'POST', url: `/api/events/${any.id}/restore` });
		expect((await events()).filter((e) => e.title === 'Soccer practice')).toHaveLength(4);
		await app.inject({ method: 'DELETE', url: `/api/events/${any.id}?scope=all` });
		await send();
		expect(cloud.store.has(SOCCER)).toBe(false);
	});

	it('changes every copy of an event that is in two calendars', async () => {
		const { app, cloud, events, send, resync } = await setup();
		const COPY = 'https://p1.icloud.com/family/dentist.ics';
		cloud.put(COPY, cloud.store.get(DENTIST)!.data);
		await resync();
		// The wall shows it once.
		const dentist = (await events()).filter((e) => e.title === 'Dentist');
		expect(dentist).toHaveLength(1);
		await app.inject({ method: 'PATCH', url: `/api/events/${dentist[0].id}`, payload: { title: 'Dentist (Dr. Lee)' } });
		expect(await send()).toMatchObject({ sent: 2 });
		for (const href of [DENTIST, COPY])
			expect(currentDetails(cloud.store.get(href)!.data, href, href)?.title).toBe('Dentist (Dr. Lee)');
	});
});

describe('new repeating events', () => {
	const zone = 'America/Los_Angeles';
	/** Practice, Tuesdays at 5:30 PM in Los Angeles from October 6: past the clocks' change on November 1. */
	const practice = (extra: object = {}) => ({
		title: 'Practice',
		allDay: false,
		start: '2026-10-07T00:30:00.000Z',
		end: '2026-10-07T01:30:00.000Z',
		location: null,
		repeat: { freq: 'weekly', every: 1, until: '2026-11-10', timeZone: zone },
		...extra,
	});
	async function repeating() {
		const t = await setup();
		const cal = (t.db.prepare(`SELECT id FROM calendars WHERE remote_id = ?`).get(CAL) as { id: string }).id;
		const post = (body: object) =>
			t.app.inject({ method: 'POST', url: '/api/events', payload: { calendarId: cal, ...body } });
		const rows = (title = 'Practice') =>
			t.db
				.prepare(
					`SELECT id, start, end, sync_state AS state, remote_id AS rid FROM events WHERE title = ? AND sync_state != 'pending_delete' ORDER BY start`,
				)
				.all(title) as { id: string; start: string; end: string; state: string; rid: string }[];
		const stored = () => [...t.cloud.store].filter(([, r]) => r.data.includes('Practice'));
		const queue = () => t.db.prepare('SELECT op FROM event_outbox').all();
		const send = () => pushOutbox(t.db, t.cloud.source, new Date(Date.now() + SEND_AFTER_MS + 1000));
		return { ...t, cal, post, rows, stored, queue, send };
	}
	const starts = ['10-07T00:30', '10-14T00:30', '10-21T00:30', '10-28T00:30', '11-04T01:30', '11-11T01:30'].map(
		(x) => `2026-${x}:00.000Z`,
	);

	it('shows every day at once and keeps them the same events once synced, at 5:30 after the clocks change', async () => {
		const { post, rows, send, resync, stored, queue } = await repeating();
		const res = await post(practice({ memberIds: [] }));
		expect(res.statusCode).toBe(201);
		expect(res.json()).toMatchObject({ start: starts[0], repeats: true, syncState: 'pending_create' });
		const was = rows();
		expect(was.map((r) => r.start)).toEqual(starts);
		// A sync that doesn't have it yet.
		await resync();
		expect(rows()).toEqual(was);
		expect(await send()).toMatchObject({ sent: 1, failed: 0 });
		expect(stored()).toHaveLength(1);
		const data = stored()[0][1].data;
		expect(data).toContain(`DTSTART;TZID=${zone}:20261006T173000`);
		expect(data).toContain('RRULE:FREQ=WEEKLY;UNTIL=20261111T075959Z');
		expect(data).toContain('BEGIN:VTIMEZONE');
		await resync();
		expect(rows()).toEqual(was.map((r) => ({ ...r, state: 'synced' })));
		expect(queue()).toEqual([]);
	});

	it('every other week on some days, and all day', async () => {
		const { post, rows } = await repeating();
		await post(practice({ repeat: { freq: 'weekly', every: 2, days: [2, 4], until: '2026-10-23', timeZone: zone } }));
		// October 6 and 8 (Tuesday, Thursday), then 20 and 22.
		expect(rows().map((r) => r.start.slice(0, 10))).toEqual(['2026-10-07', '2026-10-09', '2026-10-21', '2026-10-23']);
		await post({
			title: 'Rent',
			allDay: true,
			start: '2026-10-01',
			end: '2026-10-02',
			repeat: { freq: 'monthly', every: 1, until: '2026-12-01', timeZone: zone },
		});
		expect(rows('Rent').map((r) => r.start)).toEqual(['2026-10-01', '2026-11-01', '2026-12-01']);
		// The 31st, only in the months that have one.
		await post(
			practice({
				title: 'Bills',
				start: '2026-10-31T17:00:00.000Z',
				end: '2026-10-31T18:00:00.000Z',
				repeat: { freq: 'monthly', every: 1, until: '2027-03-31', timeZone: zone },
			}),
		);
		expect(rows('Bills').map((r) => r.start.slice(0, 10))).toEqual([
			'2026-10-31',
			'2026-12-31',
			'2027-01-31',
			'2027-03-31',
		]);
	});

	it('Undo before or after it is sent takes all of it back', async () => {
		const { app, post, rows, send, resync, stored, queue } = await repeating();
		const undo = (id: string) => app.inject({ method: 'DELETE', url: `/api/events/${id}?scope=all&undo=1` });
		expect((await undo((await post(practice())).json().id)).statusCode).toBe(204);
		expect(rows()).toEqual([]);
		await send();
		expect(stored()).toEqual([]);
		const sent = (await post(practice())).json();
		await send();
		await resync();
		expect((await undo(sent.id)).statusCode).toBe(204);
		await send();
		await resync();
		expect(stored()).toEqual([]);
		expect(rows()).toEqual([]);
		expect(queue()).toEqual([]);
	});

	it('a delete before it is sent can be taken back', async () => {
		const { app, post, rows, send, stored, queue } = await repeating();
		const made = (await post(practice())).json();
		await app.inject({ method: 'DELETE', url: `/api/events/${made.id}?scope=all` });
		expect(rows()).toEqual([]);
		await app.inject({ method: 'POST', url: `/api/events/${made.id}/restore` });
		expect(rows().map((r) => r.state)).toEqual(starts.map(() => 'pending_create'));
		await send();
		expect(stored()).toHaveLength(1);
		expect(queue()).toEqual([]);
	});

	it('every day changed before it is sent is made that way; one day skipped stays skipped', async () => {
		const { app, post, rows, send, resync } = await repeating();
		const made = (await post(practice())).json();
		const patch = { start: '2026-10-07T01:30:00.000Z', end: '2026-10-07T03:00:00.000Z', location: 'Gym', scope: 'all' };
		expect((await app.inject({ method: 'PATCH', url: `/api/events/${made.id}`, payload: patch })).statusCode).toBe(200);
		const second = rows()[1];
		expect(second.start).toBe('2026-10-14T01:30:00.000Z');
		await app.inject({ method: 'DELETE', url: `/api/events/${second.id}` });
		expect(await send()).toMatchObject({ sent: 2, failed: 0 });
		await resync();
		const after = rows();
		expect(after.map((r) => r.start)).toEqual(
			starts.filter((_, i) => i !== 1).map((s) => new Date(Date.parse(s) + 3_600_000).toISOString()),
		);
		expect(Date.parse(after[0].end) - Date.parse(after[0].start)).toBe(5_400_000);
	});

	it('moved to another day before it is sent, the days it is on move along', async () => {
		const { app, post, rows } = await repeating();
		const repeat = { freq: 'weekly', every: 1, days: [2, 4], until: '2026-10-16', timeZone: zone };
		const made = (await post(practice({ repeat }))).json();
		const patch = { start: '2026-10-08T00:30:00.000Z', end: '2026-10-08T01:30:00.000Z', scope: 'all' };
		const res = await app.inject({ method: 'PATCH', url: `/api/events/${made.id}`, payload: patch });
		expect(res.json()).toMatchObject({ start: patch.start });
		// Wednesdays and Fridays.
		expect(rows().map((r) => r.start.slice(0, 10))).toEqual(['2026-10-08', '2026-10-10', '2026-10-15', '2026-10-17']);
	});

	it('changed while it is on its way, the change follows as a change to every day', async () => {
		const { app, cloud, post, rows, send, resync, queue } = await repeating();
		const made = (await post(practice())).json();
		const write = cloud.source.writeEvent;
		cloud.source.writeEvent = async (...args) => {
			cloud.source.writeEvent = write;
			const ok = await write(...args);
			await app.inject({
				method: 'PATCH',
				url: `/api/events/${made.id}`,
				payload: { title: 'Practice (late)', scope: 'all' },
			});
			return ok;
		};
		await send();
		await resync();
		expect(rows('Practice (late)')).toHaveLength(6);
		expect(await send()).toMatchObject({ sent: 1, conflicts: 0 });
		await resync();
		expect(rows('Practice (late)').every((r) => r.state === 'synced')).toBe(true);
		expect(queue()).toEqual([]);
	});

	it('a change to one of its days waits while it cannot be made', async () => {
		const { app, cloud, post, rows, send, resync, queue } = await repeating();
		await post(practice());
		await app.inject({ method: 'DELETE', url: `/api/events/${rows()[2].id}` });
		cloud.net.down = true;
		await send();
		expect(queue()).toEqual([{ op: 'create' }, { op: 'delete' }]);
		cloud.net.down = false;
		expect(await send()).toMatchObject({ sent: 2, failed: 0 });
		await resync();
		expect(rows()).toHaveLength(5);
	});

	it('refuses what cannot be', async () => {
		const { post, app } = await repeating();
		const status = async (repeat: object) => (await post(practice({ repeat }))).statusCode;
		const weekly = { freq: 'weekly', every: 1, timeZone: zone };
		expect(await status({ ...weekly, every: 0 })).toBe(400);
		expect(await status({ ...weekly, timeZone: 'Mars/Base' })).toBe(400);
		expect(await status({ ...weekly, days: [4] })).toBe(400);
		expect(await status({ ...weekly, until: '2026-10-05' })).toBe(400);
		expect(await status({ ...weekly, freq: 'daily', days: [2] })).toBe(400);
		const local = await app.inject({ method: 'POST', url: '/api/events', payload: practice() });
		expect(local.statusCode).toBe(400);
	});
});
