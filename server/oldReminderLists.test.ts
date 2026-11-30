import { expect, it } from 'vitest';
import { household } from './testing.ts';
import { applySnapshot } from './reminders.ts';

it('a list from the old Reminders sync can be taken off Sprig, with what was waiting; the rest stay', async () => {
	const { db, call } = household();
	const items = [
		{ list: 'Groceries', title: 'Onion' },
		{ list: 'Target / Costco', title: 'Soap' },
	];
	applySnapshot(db, 'Mac', items, []);
	await call('POST', '/api/reminders', { list: 'Groceries', title: 'Rice' });
	const own = await call('POST', '/api/lists', { title: 'Groceries' });

	const gone = await call('DELETE', '/api/reminders/lists/groceries');
	expect(gone.body.lists.map((l: { title: string }) => l.title)).toEqual(['Target / Costco']);
	expect(db.prepare('SELECT * FROM reminder_outbox').all()).toEqual([]);
	expect((await call('GET', '/api/lists')).body).toEqual(own.body);
	expect((await call('DELETE', '/api/reminders/lists/groceries')).status).toBe(404);
	expect((await call('DELETE', '/api/reminders/lists/Target%20%2F%20Costco')).body.lists).toEqual([]);
});
