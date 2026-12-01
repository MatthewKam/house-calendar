import { describe, expect, it } from 'vitest';
import { household } from './testing.ts';
import { eventId } from './outbox.ts';
import type { PhoneEdit, PhoneSync } from '../shared/calendars.ts';

const people = [
	{ id: 'matt', name: 'Matt' },
	{ id: 'sam', name: 'Sam' },
];
const soon = new Date(Date.now() + 2 * 86_400_000);
const at = (h: number) => new Date(soon.getFullYear(), soon.getMonth(), soon.getDate(), h).toISOString();

type Ev = PhoneSync['events'][number];
const swim = (over: Partial<Ev> = {}): Ev => ({
	calendarId: 'home',
	id: 'swim',
	title: 'Swim',
	allDay: false,
	start: at(9),
	end: at(10),
	location: null,
	notes: null,
	...over,
});
const standup = (n: number, over: Partial<Ev> = {}): Ev => ({
	calendarId: 'home',
	id: `standup#${n}`,
	title: 'Standup',
	allDay: false,
	start: new Date(Date.parse(at(8)) + n * 86_400_000).toISOString(),
	end: new Date(Date.parse(at(9)) + n * 86_400_000).toISOString(),
	location: null,
	notes: null,
	...over,
});

/** What a phone sends: its Home calendar, which it can save to (a newer build) unless `older`. */
const sent = (events: Ev[] = [swim()], older = false): PhoneSync => ({
	name: "Matt's iPhone",
	calendars: [
		{ id: 'home', name: 'Home', color: null, account: 'iCloud', primary: true, ...(older ? {} : { writable: true }) },
	],
	events,
});

function setup() {
	const h = household(people, { syncedEdits: { soon: () => {} } });
	/** The phone sends its calendars; the edits come back. */
	const phoneSends = async (events?: Ev[]) => {
		const res = await h.call('PUT', '/api/phone-calendars/p1?member=matt', sent(events));
		expect(res.status).toBe(200);
		return res.body.edits as PhoneEdit[];
	};
	const results = (body: object[]) => h.call('POST', '/api/phone-calendars/p1/edits', { results: body });
	const calId = () => (h.db.prepare(`SELECT id FROM calendars WHERE provider = 'phone'`).get() as { id: string }).id;
	const idOf = (remoteId: string) => eventId(calId(), remoteId);
	/** Undo's few seconds pass. */
	const undoPasses = () => h.db.prepare(`UPDATE event_outbox SET send_after = '2000-01-01T00:00:00.000Z'`).run();
	const outbox = () =>
		h.db.prepare('SELECT op, remote_id, changes, state, error FROM event_outbox ORDER BY id').all() as {
			op: string;
			remote_id: string;
			changes: string;
			state: string;
			error: string | null;
		}[];
	const event = (remoteId: string) =>
		h.db.prepare('SELECT title, remote_id, sync_state FROM events WHERE remote_id = ?').get(remoteId) as
			{ title: string; remote_id: string; sync_state: string } | undefined;
	return { ...h, phoneSends, results, calId, idOf, undoPasses, outbox, event };
}

describe('changes made in Sprig to a phone calendar', () => {
	it('hand over a time zone, even when only that changed', async () => {
		const { call, phoneSends, results, idOf, undoPasses, outbox } = setup();
		const timeZone = 'America/Los_Angeles';
		await phoneSends();
		const { start, end } = swim();
		const res = await call('PATCH', `/api/events/${idOf('swim')}`, { start, end, timeZone });
		expect(res.body).toMatchObject({ timeZone });
		undoPasses();
		const [edit] = await phoneSends();
		expect(edit.changes).toMatchObject({ timeZone });
		expect(Date.parse(edit.changes.start as string)).toBe(Date.parse(start));
		await results([{ id: edit.id, version: edit.version, saved: true }]);
		expect(outbox()).toEqual([]);
		// Saved, with the answer lost: the phone has it, so there's nothing more to do.
		await call('PATCH', `/api/events/${idOf('swim')}`, { start, end, timeZone: 'America/Denver' });
		undoPasses();
		expect(await phoneSends([swim({ timeZone: 'America/Denver' })])).toEqual([]);
		expect(outbox()).toEqual([]);
	});

	it('stay read-only when the phone can’t save them (an older build)', async () => {
		const { call, idOf } = setup();
		await call('PUT', '/api/phone-calendars/p1?member=matt', sent([swim()], true));
		const [cal] = (await call('GET', '/api/calendars')).body as { writable: boolean }[];
		expect(cal.writable).toBe(false);
		expect((await call('PATCH', `/api/events/${idOf('swim')}`, { title: 'Swim lesson' })).status).toBe(409);
	});

	it('wait for the phone after Undo, go back to it, and are done once it says it saved them', async () => {
		const { call, phoneSends, results, idOf, undoPasses, outbox, event } = setup();
		await phoneSends();
		const [cal] = (await call('GET', '/api/calendars')).body as { writable: boolean }[];
		expect(cal.writable).toBe(true);

		expect((await call('PATCH', `/api/events/${idOf('swim')}`, { title: 'Swim lesson' })).status).toBe(200);
		expect(event('swim')?.title).toBe('Swim lesson');
		expect((await call('GET', '/api/outbox')).body).toMatchObject({ waitingOn: ["Matt's iPhone"] });

		// Not while Undo can still take it back.
		expect(await phoneSends()).toEqual([]);
		undoPasses();
		const edits = await phoneSends();
		expect(edits).toEqual([
			{
				id: expect.any(Number),
				op: 'update',
				calendarId: 'home',
				eventId: 'swim',
				series: false,
				changes: { title: 'Swim lesson' },
				version: expect.any(String),
			},
		]);
		// Still shown as changed until the phone has it.
		expect(event('swim')?.title).toBe('Swim lesson');

		const res = await results([{ id: edits[0].id, version: edits[0].version, saved: true }]);
		expect(res.body).toEqual({ saved: 1 });
		expect(outbox()).toEqual([]);
		expect((await call('GET', '/api/outbox')).body).toMatchObject({ waitingOn: [] });
		expect(await phoneSends([swim({ title: 'Swim lesson' })])).toEqual([]);
		expect(event('swim')?.title).toBe('Swim lesson');
	});

	it('become a conflict when the phone changed the same thing', async () => {
		const { call, phoneSends, idOf, undoPasses, outbox } = setup();
		await phoneSends();
		await call('PATCH', `/api/events/${idOf('swim')}`, { title: 'Swim lesson' });
		undoPasses();
		expect(await phoneSends([swim({ title: 'Swim class' })])).toEqual([]);
		expect(outbox()).toMatchObject([{ state: 'conflict' }]);
		const status = (await call('GET', '/api/outbox')).body;
		expect(status.conflicts[0]).toMatchObject({ mine: { title: 'Swim lesson' }, theirs: { title: 'Swim class' } });
	});

	it('are done when the phone already has them (saved, but its answer never came)', async () => {
		const { call, phoneSends, idOf, undoPasses, outbox } = setup();
		await phoneSends();
		await call('PATCH', `/api/events/${idOf('swim')}`, { title: 'Swim lesson' });
		undoPasses();
		expect(await phoneSends([swim({ title: 'Swim lesson' })])).toEqual([]);
		expect(outbox()).toEqual([]);
	});

	it("keep waiting when the phone couldn't save one, and go back to it next time", async () => {
		const { call, phoneSends, results, idOf, undoPasses, outbox } = setup();
		await phoneSends();
		await call('PATCH', `/api/events/${idOf('swim')}`, { title: 'Swim lesson' });
		undoPasses();
		const [edit] = await phoneSends();
		await results([{ id: edit.id, version: edit.version, saved: false, error: 'Calendar is read-only' }]);
		expect(outbox()).toMatchObject([{ state: 'pending', error: 'Calendar is read-only' }]);
		expect(await phoneSends()).toHaveLength(1);
	});

	it('delete on the phone, or are done when it was deleted there already', async () => {
		const { call, phoneSends, results, idOf, undoPasses, outbox } = setup();
		await phoneSends([swim(), standup(0)]);
		await call('DELETE', `/api/events/${idOf('swim')}`);
		await call('DELETE', `/api/events/${idOf('standup#0')}`);
		undoPasses();
		// Standup was deleted on the phone meanwhile; Swim is still there.
		const edits = await phoneSends([swim()]);
		expect(edits).toMatchObject([{ op: 'delete', eventId: 'swim', series: false }]);
		expect(outbox()).toHaveLength(1);
		await results([{ id: edits[0].id, version: edits[0].version, saved: true }]);
		expect(outbox()).toEqual([]);
	});

	it('add new events, which keep who they are for under the id the phone gives them', async () => {
		const { call, phoneSends, results, calId, undoPasses, outbox, event, db } = setup();
		await phoneSends();
		const made = await call('POST', '/api/events', {
			title: 'Dentist',
			allDay: false,
			start: at(14),
			end: at(15),
			calendarId: calId(),
			memberIds: ['sam'],
		});
		expect(made.status).toBe(201);
		undoPasses();
		const [edit] = await phoneSends();
		expect(edit).toMatchObject({ op: 'create', calendarId: 'home', eventId: null, series: false });
		expect(edit.changes).toMatchObject({ title: 'Dentist', allDay: false });

		const onPhone = `DENT-1#${at(14)}`;
		await results([{ id: edit.id, version: edit.version, saved: true, eventId: onPhone }]);
		expect(outbox()).toEqual([]);
		expect(event(onPhone)).toMatchObject({ title: 'Dentist', sync_state: 'synced' });
		const whoFor = () =>
			db.prepare('SELECT member_id FROM event_members WHERE event_id = ?').all(eventId(calId(), onPhone));
		expect(whoFor()).toEqual([{ member_id: 'sam' }]);

		// The phone sends it: still one Dentist, still Sam's.
		const dentist = { ...swim(), id: onPhone, title: 'Dentist', start: at(14), end: at(15) };
		expect(await phoneSends([swim(), dentist])).toEqual([]);
		expect(db.prepare(`SELECT count(*) n FROM events WHERE title = 'Dentist'`).get()).toEqual({ n: 1 });
		expect(whoFor()).toEqual([{ member_id: 'sam' }]);
	});

	it('send a change made while a new event was being saved, as a change to the saved one', async () => {
		const { call, phoneSends, results, calId, undoPasses, outbox } = setup();
		await phoneSends();
		const made = await call('POST', '/api/events', {
			title: 'Dentist',
			allDay: false,
			start: at(14),
			end: at(15),
			calendarId: calId(),
			memberIds: [],
		});
		undoPasses();
		const [edit] = await phoneSends();
		await call('PATCH', `/api/events/${made.body.id}`, { title: 'Dentist (Sam)' });

		const onPhone = `DENT-1#${at(14)}`;
		await results([{ id: edit.id, version: edit.version, saved: true, eventId: onPhone }]);
		expect(outbox()).toMatchObject([{ op: 'update', remote_id: onPhone }]);
		undoPasses();
		const dentist = { ...swim(), id: onPhone, title: 'Dentist', start: at(14), end: at(15) };
		expect(await phoneSends([dentist])).toMatchObject([
			{ op: 'update', eventId: onPhone, changes: { title: 'Dentist (Sam)' } },
		]);
	});

	it('to every day of a repeat, without moving the days twice', async () => {
		const { call, phoneSends, results, idOf, undoPasses, outbox } = setup();
		const days = [standup(0), standup(1)];
		await phoneSends(days);
		const hour = 3_600_000;
		await call('PATCH', `/api/events/${idOf('standup#0')}`, {
			scope: 'all',
			start: new Date(Date.parse(at(8)) + hour).toISOString(),
			end: new Date(Date.parse(at(9)) + hour).toISOString(),
		});
		undoPasses();
		const [edit] = await phoneSends(days);
		expect(edit).toMatchObject({ op: 'update', eventId: 'standup', series: true, changes: { shiftMs: hour } });

		// Moved another hour while the phone was saving the first.
		await call('PATCH', `/api/events/${idOf('standup#0')}`, {
			scope: 'all',
			start: new Date(Date.parse(at(8)) + 2 * hour).toISOString(),
			end: new Date(Date.parse(at(9)) + 2 * hour).toISOString(),
		});
		await results([{ id: edit.id, version: edit.version, saved: true }]);
		expect(JSON.parse(outbox()[0].changes)).toMatchObject({ series: true, shiftMs: hour });
	});

	it('go when the phone stops sharing the calendar', async () => {
		const { call, phoneSends, idOf, outbox } = setup();
		await phoneSends();
		await call('PATCH', `/api/events/${idOf('swim')}`, { title: 'Swim lesson' });
		expect(outbox()).toHaveLength(1);
		await call('PUT', '/api/phone-calendars/p1?member=matt', { ...sent(), calendars: [], events: [] });
		expect(outbox()).toEqual([]);
		expect((await call('GET', '/api/outbox')).body).toMatchObject({ pending: 0, waitingOn: [] });
	});

	it("can't be answered for someone else's phone", async () => {
		const { phoneSends, call } = setup();
		await phoneSends();
		expect((await call('POST', '/api/phone-calendars/nope/edits', { results: [] })).status).toBe(404);
	});
});

describe('new repeating events on a phone', () => {
	const timeZone = 'America/Los_Angeles';
	/** Practice, Tuesdays at 5:30 PM in Los Angeles, over the clocks' change on November 1. */
	const body = (extra: object = {}) => ({
		title: 'Practice',
		allDay: false,
		start: '2026-10-21T00:30:00.000Z',
		end: '2026-10-21T01:30:00.000Z',
		memberIds: ['sam'],
		repeat: { freq: 'weekly', every: 1, until: '2026-11-03', timeZone },
		...extra,
	});
	const starts = ['2026-10-21T00:30:00Z', '2026-10-28T00:30:00Z', '2026-11-04T01:30:00Z'];
	async function repeating() {
		const t = setup();
		const send = async (events: Ev[] = [], repeats = true) => {
			const res = await t.call('PUT', '/api/phone-calendars/p1?member=matt', { ...sent(events), repeats });
			expect(res.status).toBe(200);
			return res.body.edits as PhoneEdit[];
		};
		await send();
		const post = (extra?: object) => t.call('POST', '/api/events', { ...body(extra), calendarId: t.calId() });
		/** What the phone has once it's made it. */
		const onPhone = (over: Partial<Ev> = {}): Ev[] =>
			starts.map((start) => ({
				calendarId: 'home',
				id: `made#${start}`,
				title: 'Practice',
				allDay: false,
				start,
				end: new Date(Date.parse(start) + 3_600_000).toISOString(),
				location: null,
				notes: null,
				...over,
			}));
		const rows = () =>
			t.db
				.prepare(
					`SELECT e.remote_id AS rid, e.title, e.start, e.sync_state AS state,
             (SELECT group_concat(member_id) FROM event_members m WHERE m.event_id = e.id) AS who
           FROM events e WHERE e.sync_state != 'pending_delete' ORDER BY e.start`,
				)
				.all() as { rid: string; title: string; start: string; state: string; who: string | null }[];
		const made = (e: PhoneEdit) =>
			t.results([{ id: e.id, version: e.version, saved: true, eventId: `made#${starts[0]}` }]);
		return { ...t, send, post, onPhone, rows, made };
	}

	it('only with an app that can make them', async () => {
		const { call, post, send } = await repeating();
		const can = async () => ((await call('GET', '/api/calendars')).body as { repeats: boolean }[])[0].repeats;
		expect(await can()).toBe(true);
		await send([], false);
		expect(await can()).toBe(false);
		expect((await post()).status).toBe(400);
	});

	it('is handed over with its rule, and its days stay the same days under the phone’s id', async () => {
		const { call, post, send, onPhone, rows, made, outbox } = await repeating();
		const res = await post({ alert: 15, reminders: [{ before: null, note: 'Water' }] });
		expect(res.status).toBe(201);
		expect(res.body).toMatchObject({ repeats: true, start: '2026-10-21T00:30:00.000Z' });
		expect(rows().map((r) => Date.parse(r.start))).toEqual(starts.map((x) => Date.parse(x)));
		const [edit] = await send();
		expect(edit).toMatchObject({ op: 'create', eventId: null, series: false, changes: { repeat: body().repeat } });
		await made(edit);
		const expected = starts.map((x) => ({ rid: `made#${x}`, title: 'Practice', state: 'synced', who: 'sam' }));
		expect(rows()).toMatchObject(expected);
		expect(outbox()).toEqual([]);
		expect(await send(onPhone())).toEqual([]);
		expect(rows()).toMatchObject(expected);
		// Its alert and reminder came along.
		const key = `series:${(await call('GET', '/api/calendars')).body[0].id}:made`;
		expect((await call('GET', '/api/event-alerts')).body).toEqual([{ key, minutes: 15 }]);
		expect((await call('GET', '/api/special-reminders')).body).toMatchObject([{ key, note: 'Water' }]);
	});

	it('all day: each day by when it starts on the phone’s clock', async () => {
		const { post, rows } = await repeating();
		await post({
			allDay: true,
			start: '2026-10-31',
			end: '2026-11-01',
			repeat: { freq: 'daily', every: 1, until: '2026-11-02', timeZone },
		});
		expect(rows().map((r) => r.rid.split('#')[1])).toEqual([
			'2026-10-31T07:00:00Z',
			'2026-11-01T07:00:00Z',
			'2026-11-02T08:00:00Z',
		]);
	});

	it('one day taken off before the phone has it waits, then goes to the phone under its id', async () => {
		const { call, post, send, onPhone, rows, made, undoPasses, outbox, idOf } = await repeating();
		await post();
		const second = rows()[1].rid;
		expect((await call('DELETE', `/api/events/${idOf(second)}`)).status).toBe(204);
		undoPasses();
		const edits = await send();
		expect(edits.map((e) => e.op)).toEqual(['create']);
		await made(edits[0]);
		expect(outbox()).toMatchObject([{ op: 'delete', remote_id: `made#${starts[1]}` }]);
		expect(rows()).toHaveLength(2);
		expect(await send(onPhone())).toMatchObject([{ op: 'delete', eventId: `made#${starts[1]}`, series: false }]);
	});

	it('every day changed while the phone was making it: the change follows', async () => {
		const { call, post, send, onPhone, rows, made, undoPasses, idOf } = await repeating();
		await post();
		const [edit] = await send();
		const patch = { title: 'Practice (late)', scope: 'all' };
		expect((await call('PATCH', `/api/events/${idOf(rows()[0].rid)}`, patch)).status).toBe(200);
		undoPasses();
		await made(edit);
		expect(rows().map((r) => r.title)).toEqual(Array(3).fill('Practice (late)'));
		expect(await send(onPhone())).toMatchObject([
			{ op: 'update', eventId: 'made', series: true, changes: { title: 'Practice (late)' } },
		]);
	});

	it('Undo before the phone has it, and while the phone was making it', async () => {
		const { call, post, send, onPhone, rows, made, outbox } = await repeating();
		const undo = (id: string) => call('DELETE', `/api/events/${id}?scope=all&undo=1`);
		await undo((await post()).body.id);
		expect(rows()).toEqual([]);
		expect(await send()).toEqual([]);
		expect(outbox()).toEqual([]);
		const again = (await post()).body;
		const [edit] = await send();
		await undo(again.id);
		await made(edit);
		expect(rows()).toEqual([]);
		expect(await send(onPhone())).toMatchObject([{ op: 'delete', eventId: 'made', series: true }]);
		expect(rows()).toEqual([]);
	});
});

describe('changing how a phone’s event repeats', () => {
	const timeZone = 'America/Los_Angeles';
	const weekly = { freq: 'weekly', every: 1, until: '2026-11-10', timeZone };
	const biweekly = { freq: 'weekly', every: 2, until: '2026-11-30', timeZone };
	const days = ['10-21T00:30', '10-28T00:30', '11-04T01:30', '11-11T01:30'].map((d) => `2026-${d}:00Z`);
	const ev = (id: string, start: string, over: Partial<Ev> = {}): Ev => ({
		calendarId: 'home',
		id: `${id}#${start}`,
		title: 'Practice',
		allDay: false,
		start,
		end: new Date(Date.parse(start) + 3_600_000).toISOString(),
		location: null,
		notes: null,
		...over,
	});
	const was = days.map((d) => ev('prac', d));
	const swims = ev('swim', days[0], { title: 'Swim' });
	const rulesNow: object = { prac: { repeat: weekly, why: null, repeats: true } };
	async function phone(rules: object | undefined = rulesNow) {
		const t = setup();
		const send = async (events: Ev[] = [...was, swims], r: object | undefined = rules) => {
			const res = await t.call('PUT', '/api/phone-calendars/p1?member=matt', {
				...sent(events),
				repeats: true,
				...(r ? { rules: r } : {}),
			});
			expect(res.status).toBe(200);
			return res.body.edits as PhoneEdit[];
		};
		await send();
		const id = (n: number) => t.idOf(`prac#${days[n]}`);
		const patch = (n: number, body: object) => t.call('PATCH', `/api/events/${id(n)}`, { scope: 'all', ...body });
		const when = (title = 'Practice') =>
			(
				t.db
					.prepare(`SELECT start FROM events WHERE title = ? AND sync_state != 'pending_delete' ORDER BY start`)
					.all(title) as { start: string }[]
			).map((r) => r.start.slice(5, 16));
		return { ...t, send, id, patch, when };
	}
	const SPLIT = ['10-21T00:30', '10-28T00:30', '11-11T01:30', '11-25T01:30'];

	it('needs a newer app, and says what it cannot change and why', async () => {
		const old = await phone(undefined);
		const t = setup();
		await t.phoneSends(was);
		expect((await t.call('GET', `/api/events/${t.idOf(was[0].id)}/rule`)).body.why).toMatch(/updating/);
		expect(old).toBeTruthy();
		for (const [why, says] of [
			['guests', /guests/],
			['day', /another day/],
			['other', /on the phone/],
		] as const) {
			const p = await phone({ prac: { repeat: null, why, repeats: true } });
			expect((await p.call('GET', `/api/events/${p.id(1)}/rule`)).body.why).toMatch(says);
			expect((await p.patch(1, { repeat: biweekly })).status).toBe(409);
			expect(p.outbox()).toEqual([]);
		}
	});

	it('knows which of them repeat', async () => {
		const { call, idOf, id } = await phone();
		const repeats = async (x: string) => (await call('PATCH', `/api/events/${x}`, { memberIds: [] })).body.repeats;
		expect(await repeats(id(1))).toBe(true);
		expect(await repeats(idOf(swims.id))).toBe(false);
		expect((await call('GET', `/api/events/${id(1)}/rule`)).body).toEqual({ repeat: weekly, why: null });
		expect((await call('GET', `/api/events/${idOf(swims.id)}/rule`)).body).toEqual({ repeat: null, why: null });
	});

	it('shows it at once, hands it over after Undo, and both halves keep what Sprig has on it', async () => {
		const { call, patch, id, send, when, undoPasses, results, outbox, db } = await phone();
		await call('PUT', `/api/events/${id(1)}/alert`, { minutes: 15 });
		await call('PUT', `/api/events/${id(1)}/people`, { memberIds: ['sam'] });
		const res = await patch(1, { repeat: biweekly, title: 'Training' });
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ id: id(1), title: 'Training', repeats: true, memberIds: ['sam'] });
		expect([...when(), ...when('Training')]).toEqual(SPLIT);
		expect(await send()).toEqual([]);
		expect([...when(), ...when('Training')]).toEqual(SPLIT);
		undoPasses();
		const [edit] = await send();
		expect(edit).toMatchObject({
			op: 'update',
			eventId: was[1].id,
			series: false,
			changes: { title: 'Training', future: true, repeat: biweekly },
		});
		await results([{ id: edit.id, version: edit.version, saved: true, eventId: `new#${days[1]}` }]);
		expect(outbox()).toEqual([]);
		const there = [
			was[0],
			...[days[1], days[3], '2026-11-25T01:30:00Z'].map((d) => ev('new', d, { title: 'Training' })),
		];
		const both = {
			prac: { repeat: { ...weekly, until: '2026-10-26' }, why: null, repeats: true },
			new: { repeat: biweekly, why: null, repeats: true },
		};
		expect(await send(there, both)).toEqual([]);
		expect([...when(), ...when('Training')]).toEqual(SPLIT);
		expect(db.prepare('SELECT COUNT(*) n FROM event_alerts').get()).toEqual({ n: 2 });
		expect(db.prepare(`SELECT COUNT(*) n FROM event_members m JOIN events e ON e.id = m.event_id`).get()).toEqual({
			n: 4,
		});
	});

	it('only when it stops, never again, and an ordinary one starting to repeat', async () => {
		const a = await phone();
		await a.patch(2, { repeat: { ...weekly, until: '2026-11-03' } });
		expect(JSON.parse(a.outbox()[0].changes)).toMatchObject({ only: 'until' });
		expect(a.when()).toEqual(['10-21T00:30', '10-28T00:30', '11-04T01:30']);
		const b = await phone();
		const got = await b.patch(1, { repeat: null, title: 'Last' });
		expect(got.status).toBe(200);
		expect([...b.when(), ...b.when('Last')]).toEqual(['10-21T00:30', '10-28T00:30']);
		b.undoPasses();
		expect((await b.send())[0].changes).toEqual({ title: 'Last', future: true, repeat: null });
		const c = await phone();
		const one = await c.call('PATCH', `/api/events/${c.idOf(swims.id)}`, { repeat: weekly });
		expect(one.body.repeats).toBe(true);
		expect(c.when('Swim')).toEqual(['10-21T00:30', '10-28T00:30', '11-04T01:30', '11-11T01:30']);
	});

	it('takes no other change till the phone has it, and none when one is waiting already', async () => {
		const { call, patch, id, idOf, outbox, send } = await phone();
		await patch(1, { repeat: biweekly });
		for (const n of [0, 1]) expect((await patch(n, { title: 'No' })).status).toBe(409);
		// The days it will have, too.
		expect((await call('DELETE', `/api/events/${idOf(`prac#${days[3]}`)}`)).status).toBe(409);
		expect((await call('DELETE', `/api/events/${id(0)}?scope=all`)).status).toBe(409);
		expect((await patch(0, { memberIds: ['sam'] })).status).toBe(200);
		expect(outbox()).toHaveLength(1);
		const other = await phone();
		await other.patch(2, { title: 'Match', scope: 'one' });
		expect((await other.patch(1, { repeat: biweekly })).status).toBe(409);
		expect(await send()).toEqual([]);
	});

	it('changed on the phone meanwhile: asks which to keep', async () => {
		const { patch, send, undoPasses, outbox, when, call } = await phone();
		await patch(1, { repeat: biweekly });
		undoPasses();
		const daily = { prac: { repeat: { freq: 'daily', every: 1, timeZone }, why: null, repeats: true } };
		expect(await send([...was, swims], daily)).toEqual([]);
		expect(outbox()[0].state).toBe('conflict');
		const { conflicts } = (await call('GET', '/api/outbox')).body as { conflicts: { id: number; changed: string[] }[] };
		expect(conflicts[0].changed).toEqual([]);
		await call('POST', `/api/outbox/${conflicts[0].id}/resolve`, { keep: 'theirs' });
		await send([...was, swims], daily);
		expect(when()).toHaveLength(4);
	});

	it('the phone cannot save it: tried three times, then as it was', async () => {
		const { patch, send, undoPasses, results, outbox, when } = await phone();
		await patch(1, { repeat: biweekly });
		undoPasses();
		for (let i = 0; i < 3; i++) {
			const [edit] = await send();
			await results([{ id: edit.id, version: edit.version, saved: false, error: 'No' }]);
		}
		expect(outbox()).toEqual([]);
		await send();
		expect(when()).toEqual(days.map((d) => d.slice(5, 16)));
	});
});
