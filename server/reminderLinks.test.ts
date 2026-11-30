import { describe, expect, it } from 'vitest';
import { household } from './testing.ts';
import { wakePhones } from './phoneWake.ts';
import { sendDue, type Pusher } from './push.ts';
import type { ApplePusher } from './apns.ts';
import type { PhoneReminder, ReminderEdit, ReminderLink } from '../shared/reminderLinks.ts';
import type { SprigItem } from '../shared/lists.ts';

const TOKEN = 'ab'.repeat(32);
const DUE = '2099-01-02T17:00:00.000Z';
const link = { phone: 'p1', phoneName: "Matt's iPhone", calendarId: 'cal', calendarName: 'Groceries' };

async function setup({ linked = true, add = [] as string[] } = {}) {
	const h = household([
		{ id: 'matt', name: 'Matt' },
		{ id: 'sam', name: 'Sam' },
		{ id: 'kid', name: 'Kid', birthdate: '2022-01-01' },
	]);
	const { call, db } = h;
	const listId = (await call('POST', '/api/lists', { title: 'Groceries' })).body[0].id as string;
	const items = async () => (await call('GET', '/api/lists')).body[0].items as SprigItem[];
	const item = async (title: string) => (await items()).find((i) => i.title === title)!;
	const put = (title: string, more: object = {}) => call('POST', `/api/lists/${listId}/items`, { title, ...more });
	const change = async (title: string, to: object) => call('PATCH', `/api/lists/items/${(await item(title)).id}`, to);
	const remove = async (title: string) => call('DELETE', `/api/lists/items/${(await item(title)).id}`);
	for (const t of add) await put(t);
	if (linked) await call('POST', `/api/lists/${listId}/reminders?member=matt`, link);

	// The phone: its reminders, and sending, saving and reporting as the app does.
	const phone = new Map<string, PhoneReminder>();
	let n = 0;
	const remind = (title: string, more: Partial<PhoneReminder> = {}) => {
		const id = `r${++n}`;
		phone.set(id, { id, title, done: false, due: null, alarm: false, changedAt: null, ...more });
		return id;
	};
	const send = async () => {
		const res = await call('PUT', '/api/phone-reminders/p1', {
			lists: [{ listId, items: [...phone.values()] }],
			lost: [],
			wake: { token: TOKEN, sandbox: true },
		});
		expect(res.status).toBe(200);
		return res.body as { edits: ReminderEdit[]; links: ReminderLink[] };
	};
	const save = (edits: ReminderEdit[]) =>
		edits.map((e) => {
			let reminderId = e.reminderId;
			if (e.op === 'add') reminderId = remind(e.changes.title!, e.changes);
			else if (e.op === 'delete') phone.delete(reminderId!);
			else {
				const alarm = 'due' in e.changes ? { alarm: false } : {};
				phone.set(reminderId!, { ...phone.get(reminderId!)!, ...e.changes, ...alarm });
			}
			return { id: e.id, version: e.version, ok: true, reminderId };
		});
	const report = (results: object[]) => call('POST', '/api/phone-reminders/p1/edits', { results });
	const sync = async () => {
		const { edits } = await send();
		if (edits.length) await report(save(edits));
		return edits;
	};
	const there = () => [...phone.values()].map((r) => `${r.title}${r.done ? ' ✓' : ''}`).sort();
	const here = async () => (await items()).map((i) => `${i.title}${i.done ? ' ✓' : ''}`).sort();
	const by = (title: string) => [...phone.values()].find((r) => r.title === title)!;
	const alter = (title: string, to: Partial<PhoneReminder>) => phone.set(by(title).id, { ...by(title), ...to });
	return {
		...h,
		db,
		listId,
		items,
		item,
		put,
		change,
		remove,
		phone,
		remind,
		send,
		save,
		report,
		sync,
		there,
		here,
		by,
		alter,
	};
}

describe('linking', () => {
	it('is a grown-up’s, once per list and per Reminders list', async () => {
		const { call, listId } = await setup({ linked: false });
		const url = `/api/lists/${listId}/reminders`;
		expect((await call('POST', `${url}?member=kid`, link)).status).toBe(403);
		expect((await call('POST', url, link)).status).toBe(403);
		expect((await call('POST', `/api/lists/nope/reminders?member=matt`, link)).status).toBe(404);
		expect((await call('POST', `${url}?member=matt`, link)).status).toBe(201);
		expect((await call('POST', `${url}?member=sam`, { ...link, phone: 'p2' })).status).toBe(409);
		expect((await call('POST', `${url}?member=sam`, link)).status).toBe(403);
		const other = (await call('POST', '/api/lists', { title: 'Other' })).body[1].id as string;
		expect((await call('POST', `/api/lists/${other}/reminders?member=matt`, link)).status).toBe(409);
		expect((await call('GET', '/api/reminder-links')).body).toMatchObject([
			{ listId, phone: 'p1', memberId: 'matt', calendarName: 'Groceries', lastSync: null, lost: null },
		]);
	});

	it('combines what’s open on both, joining the same names', async () => {
		const { sync, remind, here, there, put } = await setup({ linked: true });
		await put('Milk');
		await put('Eggs');
		remind('milk ');
		remind('Bread');
		remind('Old cheese', { done: true });
		await sync();
		expect(await here()).toEqual(['Bread', 'Eggs', 'Milk']);
		expect(there()).toEqual(['Bread', 'Eggs', 'Milk', 'Old cheese ✓']);
		expect(await sync()).toEqual([]);
	});

	it('joining keeps a when from here, or takes theirs', async () => {
		const { sync, remind, put, item, by } = await setup();
		await put('Milk', { due: '2099-03-01' });
		await put('Eggs');
		remind('Milk', { due: '2099-04-01' });
		remind('Eggs', { due: DUE });
		await sync();
		expect(by('Milk').due).toBe('2099-03-01');
		expect((await item('Eggs')).due).toBe(DUE);
		expect(await sync()).toEqual([]);
	});

	it('unlinking, and deleting the list here, leave the reminders alone', async () => {
		const { call, sync, listId, here, there, send } = await setup({ add: ['Milk'] });
		await sync();
		expect((await call('DELETE', `/api/lists/${listId}/reminders`)).status).toBe(204);
		expect(await send()).toEqual({ edits: [], links: [] });
		expect(await here()).toEqual(['Milk']);
		await call('POST', `/api/lists/${listId}/reminders?member=matt`, link);
		await sync();
		expect(there()).toEqual(['Milk']);
		await call('DELETE', `/api/lists/${listId}`);
		expect(await send()).toEqual({ edits: [], links: [] });
		expect(there()).toEqual(['Milk']);
	});
});

describe('changes', () => {
	it('here go there: name, tick, when, delete', async () => {
		const { sync, change, remove, there, by } = await setup({ add: ['Milk', 'Eggs', 'Bread'] });
		await sync();
		await change('Milk', { title: 'Oat milk', due: DUE });
		await change('Eggs', { done: true });
		await remove('Bread');
		await sync();
		expect(there()).toEqual(['Eggs ✓', 'Oat milk']);
		expect(by('Oat milk').due).toBe(DUE);
		await change('Eggs', { done: false });
		await change('Oat milk', { due: null });
		await sync();
		expect(there()).toEqual(['Eggs', 'Oat milk']);
		expect(by('Oat milk').due).toBeNull();
		expect(await sync()).toEqual([]);
	});

	it('there come here, and who it’s for and its section stay', async () => {
		const { sync, put, alter, item, items, here, phone, by } = await setup();
		await put('Milk', { memberId: 'sam', section: 'Pancakes' });
		await put('Eggs');
		await put('Bread');
		await sync();
		alter('Milk', { title: 'Oat milk', due: '2099-03-01' });
		alter('Eggs', { done: true });
		phone.delete(by('Bread').id);
		expect(await sync()).toEqual([]);
		expect(await here()).toEqual(['Eggs ✓', 'Oat milk']);
		expect(await item('Oat milk')).toMatchObject({ due: '2099-03-01', memberId: 'sam', section: 'Pancakes' });
		expect((await item('Eggs')).doneBy).toBe('matt');
		alter('Eggs', { done: false });
		await sync();
		expect((await items()).every((i) => !i.done && i.doneBy === null)).toBe(true);
	});

	it('to different things on each side are both kept', async () => {
		const { sync, change, alter, item, by } = await setup({ add: ['Milk'] });
		await sync();
		await change('Milk', { due: DUE });
		alter('Milk', { title: 'Oat milk' });
		await sync();
		expect((await item('Oat milk')).due).toBe(DUE);
		expect(by('Oat milk').due).toBe(DUE);
	});

	it.each([
		['2099-01-01T00:00:00.000Z', 'From Reminders'],
		['2001-01-01T00:00:00.000Z', 'From Sprig'],
		[null, 'From Sprig'],
	])('to the same thing: the later is kept (%s)', async (changedAt, name) => {
		const { sync, change, alter, here, there } = await setup({ add: ['Milk'] });
		await sync();
		await change('Milk', { title: 'From Sprig' });
		alter('Milk', { title: 'From Reminders', changedAt });
		await sync();
		expect(await here()).toEqual([name]);
		expect(there()).toEqual([name]);
	});

	it('beat a deletion on the other side, but a tick doesn’t', async () => {
		const { sync, change, remove, alter, here, there, phone, by } = await setup({ add: ['A', 'B', 'C', 'D'] });
		await sync();
		// Deleted here, changed there.
		await remove('A');
		alter('A', { title: 'A2' });
		// Deleted there, changed here.
		phone.delete(by('B').id);
		await change('B', { title: 'B2' });
		// Deleted here, ticked there.
		await remove('C');
		alter('C', { done: true });
		await sync();
		expect(await here()).toEqual(['A2', 'B2', 'D']);
		expect(there()).toEqual(['A2', 'B2', 'C ✓', 'D']);
		expect(await sync()).toEqual([]);
	});

	it('Clear done ticks there and deletes nothing', async () => {
		const { call, listId, sync, change, there, here } = await setup({ add: ['Milk', 'Eggs'] });
		await sync();
		await change('Milk', { done: true });
		await call('DELETE', `/api/lists/${listId}/done`);
		await sync();
		expect(there()).toEqual(['Eggs', 'Milk ✓']);
		expect(await sync()).toEqual([]);
		expect(await here()).toEqual(['Eggs']);
	});

	it('a ticked reminder no longer sent stays here', async () => {
		const { sync, change, phone, by, here } = await setup({ add: ['Milk'] });
		await sync();
		await change('Milk', { done: true });
		await sync();
		phone.delete(by('Milk').id);
		await sync();
		expect(await here()).toEqual(['Milk ✓']);
	});

	it('a repeating reminder ticked here comes back with its next time', async () => {
		const { sync, remind, change, alter, item } = await setup();
		remind('Bins', { due: '2099-03-01' });
		await sync();
		await change('Bins', { done: true });
		await sync();
		alter('Bins', { done: false, due: '2099-03-08' });
		await sync();
		expect(await item('Bins')).toMatchObject({ done: false, due: '2099-03-08' });
	});
});

describe('when things go wrong', () => {
	it('an add whose result never arrived isn’t made twice', async () => {
		const { send, save, sync, put, there, here } = await setup();
		await put('Milk');
		save((await send()).edits);
		expect(await sync()).toEqual([]);
		expect(there()).toEqual(['Milk']);
		expect(await here()).toEqual(['Milk']);
	});

	it('an add deleted here before its result arrived goes there too', async () => {
		const { send, save, sync, put, remove, there } = await setup();
		await put('Milk');
		save((await send()).edits);
		await remove('Milk');
		await sync();
		expect(there()).toEqual([]);
	});

	it('a new reminder named like one just deleted or ticked here is a new one', async () => {
		const { send, save, sync, remove, change, remind, there, here, phone, by } = await setup({ add: ['Milk', 'Eggs'] });
		await sync();
		await remove('Milk');
		save((await send()).edits);
		remind('Milk');
		await change('Eggs', { done: true });
		await sync();
		phone.delete(by('Eggs').id);
		remind('Eggs');
		await sync();
		expect(there()).toEqual(['Eggs', 'Milk']);
		expect(await here()).toEqual(['Eggs', 'Eggs ✓', 'Milk']);
	});

	it('an update whose result never arrived isn’t taken for a change there', async () => {
		const { send, save, sync, change, there, here } = await setup({ add: ['A'] });
		await sync();
		await change('A', { title: 'B' });
		save((await send()).edits);
		await change('B', { title: 'C' });
		await sync();
		expect(there()).toEqual(['C']);
		expect(await here()).toEqual(['C']);
	});

	it('an edit that failed is handed out again', async () => {
		const { send, report, sync, put, there } = await setup();
		await put('Milk');
		const { edits } = await send();
		await report(edits.map((e) => ({ id: e.id, version: e.version, ok: false, reminderId: null })));
		await sync();
		expect(there()).toEqual(['Milk']);
	});

	it('a change made here while the phone was saving isn’t lost', async () => {
		const { send, save, report, sync, change, there } = await setup({ add: ['A'] });
		await sync();
		await change('A', { title: 'B' });
		const { edits } = await send();
		await change('B', { title: 'C' });
		await report(save(edits));
		await sync();
		expect(there()).toEqual(['C']);
	});

	it('new ids for the same reminders (iCloud started afresh) keep the items', async () => {
		const { sync, put, phone, item, here } = await setup();
		await put('Milk', { memberId: 'sam' });
		await put('Eggs');
		await sync();
		const all = [...phone.values()];
		phone.clear();
		for (const r of all) phone.set(`new-${r.id}`, { ...r, id: `new-${r.id}` });
		expect(await sync()).toEqual([]);
		expect(await here()).toEqual(['Eggs', 'Milk']);
		expect((await item('Milk')).memberId).toBe('sam');
	});

	it('every reminder gone at once waits before anything is deleted', async () => {
		const { db, sync, phone, here } = await setup({ add: ['A', 'B', 'C'] });
		await sync();
		const all = [...phone];
		phone.clear();
		expect(await sync()).toEqual([]);
		expect(await here()).toEqual(['A', 'B', 'C']);
		// Back: nothing happened.
		for (const [id, r] of all) phone.set(id, r);
		expect(await sync()).toEqual([]);
		// Gone for good.
		phone.clear();
		await sync();
		db.prepare(`UPDATE reminder_links SET emptied_at = '2001-01-01T00:00:00.000Z'`).run();
		await sync();
		expect(await here()).toEqual([]);
	});

	it('access or the list going keeps the items, and it carries on after', async () => {
		const { call, listId, sync, here } = await setup({ add: ['Milk'] });
		await sync();
		const lost = { lists: [], lost: [{ listId, why: 'access' }] };
		expect((await call('PUT', '/api/phone-reminders/p1', lost)).body.links).toMatchObject([{ lost: 'access' }]);
		expect(await here()).toEqual(['Milk']);
		await sync();
		expect((await call('GET', '/api/reminder-links')).body).toMatchObject([{ lost: null }]);
	});

	it('another phone can’t touch it', async () => {
		const { call, listId, sync, here } = await setup({ add: ['Milk'] });
		await sync();
		const res = await call('PUT', '/api/phone-reminders/p2', { lists: [{ listId, items: [] }], lost: [] });
		expect(res.body).toEqual({ edits: [], links: [] });
		expect(await here()).toEqual(['Milk']);
	});
});

describe('waking the phone', () => {
	it('wakes it only while something waits for it', async () => {
		const { db, sync, send, report, change, put, remove } = await setup({ add: ['Milk'] });
		const apple: ApplePusher = { async send() {}, async wake() {} };
		const woken = async () => (await wakePhones(db, apple, new Map())).woken;
		await sync();
		expect(await woken()).toEqual([]);
		await change('Milk', { done: true });
		expect(await woken()).toEqual(['p1']);
		await sync();
		expect(await woken()).toEqual([]);
		await put('Eggs');
		expect(await woken()).toEqual(['p1']);
		await sync();
		await remove('Eggs');
		expect(await woken()).toEqual(['p1']);
		// One it keeps failing to save stops waking it.
		for (let i = 0; i < 3; i++) {
			const { edits } = await send();
			await report(edits.map((e) => ({ id: e.id, version: e.version, ok: false, reminderId: null })));
		}
		expect(await woken()).toEqual([]);
	});
});

describe('alerts', () => {
	it('come from Reminders on the linked phone when set there, and from Sprig everywhere else', async () => {
		const { db, sync, remind, change } = await setup();
		const add = db.prepare(
			`INSERT INTO push_devices (id, endpoint, subscription, member_id, time_zone, created_at) VALUES (?, ?, ?, ?, 'UTC', '2001-01-01T00:00:00.000Z')`,
		);
		add.run('d1', `apple:${TOKEN}`, JSON.stringify({ token: TOKEN, sandbox: true }), 'matt');
		add.run('d2', 'https://push.example/sam', JSON.stringify({ endpoint: 'https://push.example/sam' }), 'sam');
		let got: string[] = [];
		const pusher = {
			publicKey: '',
			send: async () => void got.push('sam'),
			apple: { send: async () => void got.push('matt'), wake: async () => {} },
		} as unknown as Pusher;
		const due = async (at: string) => {
			got = [];
			await sendDue(db, pusher, new Date(Date.parse(at) + 60_000));
			return got.sort();
		};
		remind('Dentist', { due: DUE, alarm: true });
		remind('Vet', { due: '2099-01-05T17:00:00.000Z' });
		await sync();
		expect(await due(DUE)).toEqual(['sam']);
		expect(await due('2099-01-05T17:00:00.000Z')).toEqual(['matt', 'sam']);
		// Its time moved in Sprig: Sprig alerts everywhere, before and after the phone has saved it.
		await change('Dentist', { due: '2099-01-03T17:00:00.000Z' });
		await sync();
		expect(await due('2099-01-03T17:00:00.000Z')).toEqual(['matt', 'sam']);
	});
});
