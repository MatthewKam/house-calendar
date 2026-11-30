import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DB } from './db.ts';
import { kidIds } from './privacy.ts';
import { schemaOf } from './schemas.ts';
import { mergeList, takeResults, type LinkRow } from './reminderMerge.ts';
import {
	NewReminderLink,
	PhoneReminderSync,
	ReminderEditResults,
	type PhoneReminderAnswer,
	type ReminderLink,
} from '../shared/reminderLinks.ts';

// Sprig lists linked to a list in someone's iPhone Reminders, kept the same both ways: no password, the
// app asks to see Reminders and sends only the lists that were linked. The phone sends each one whole, and
// is answered with Sprig's changes to save (reminderMerge.ts); it reports back what it saved. One phone
// links a list: other people's phones get it by sharing the list in Reminders, so nothing is made twice.
// Who an item is for and its section stay in Sprig (apps can't reach Reminders' sections). Unlinking, or
// the list or access going on the phone, deletes nothing on either side.

const toLink = (r: LinkRow): ReminderLink => ({
	listId: r.list_id,
	phone: r.phone,
	phoneName: r.phone_name,
	memberId: r.member_id,
	calendarId: r.calendar_id,
	calendarName: r.calendar_name,
	lastSync: r.last_sync,
	lost: r.lost,
});

export function registerReminderLinks(app: FastifyInstance, db: DB, onChanged?: () => void) {
	const linkOf = (listId: string) =>
		db.prepare('SELECT * FROM reminder_links WHERE list_id = ?').get(listId) as LinkRow | undefined;
	const linksOf = (phone: string) =>
		db.prepare('SELECT * FROM reminder_links WHERE phone = ? ORDER BY rowid').all(phone) as LinkRow[];
	/** Whose phone it is. Signed out (a household on its own, or tests) everything is open, and ?member= says. */
	const asking = (req: FastifyRequest<{ Querystring: { member?: string } }>) =>
		req.raw.viewer ? req.raw.viewer.memberId : req.query.member;
	const notTheirs = (req: FastifyRequest, links: LinkRow[]) =>
		!!req.raw.viewer && links.some((l) => l.member_id !== req.raw.viewer!.memberId);
	const someoneElses = { error: "That's someone else's phone" };

	app.get('/api/reminder-links', async () =>
		(db.prepare('SELECT * FROM reminder_links ORDER BY rowid').all() as LinkRow[]).map(toLink),
	);

	app.post<{ Params: { id: string }; Querystring: { member?: string }; Body: NewReminderLink }>(
		'/api/lists/:id/reminders',
		{ schema: { body: schemaOf(NewReminderLink) } },
		async (req, reply) => {
			const memberId = asking(req);
			const member = memberId && db.prepare('SELECT 1 FROM members WHERE id = ?').get(memberId);
			if (!memberId || !member || kidIds(db).has(memberId))
				return reply.code(403).send({ error: 'A grown-up signed in on this phone can link its Reminders' });
			if (!db.prepare('SELECT 1 FROM lists WHERE id = ?').get(req.params.id))
				return reply.code(404).send({ error: 'List not found' });
			const { phone, phoneName, calendarId, calendarName } = req.body;
			if (linksOf(phone).some((l) => l.member_id !== memberId)) return reply.code(403).send(someoneElses);
			if (linkOf(req.params.id)) return reply.code(409).send({ error: 'This list already syncs with Reminders' });
			if (linksOf(phone).some((l) => l.calendar_id === calendarId))
				return reply.code(409).send({ error: 'That Reminders list already syncs with another list' });
			db.prepare(
				`INSERT INTO reminder_links (list_id, phone, phone_name, member_id, calendar_id, calendar_name)
         VALUES (?, ?, ?, ?, ?, ?)`,
			).run(req.params.id, phone, phoneName, memberId, calendarId, calendarName);
			return reply.code(201).send(toLink(linkOf(req.params.id)!));
		},
	);

	// Unlinks a list: both sides keep everything. Any parent.
	app.delete<{ Params: { id: string } }>('/api/lists/:id/reminders', async (req, reply) => {
		if (!db.prepare('DELETE FROM reminder_links WHERE list_id = ?').run(req.params.id).changes)
			return reply.code(404).send({ error: 'Not linked' });
		return reply.code(204).send();
	});

	// A phone's linked lists, sent by the person signed in on it.
	app.put<{ Params: { phone: string }; Body: PhoneReminderSync }>(
		'/api/phone-reminders/:phone',
		{ schema: { body: schemaOf(PhoneReminderSync) }, bodyLimit: 8 * 1024 * 1024 },
		async (req, reply): Promise<PhoneReminderAnswer> => {
			const { phone } = req.params;
			const { lists, lost, wake } = req.body;
			if (notTheirs(req, linksOf(phone))) return reply.code(403).send(someoneElses);
			return db.transaction(() => {
				const byList = new Map(linksOf(phone).map((l) => [l.list_id, l]));
				for (const { listId, why } of lost)
					db.prepare('UPDATE reminder_links SET lost = ? WHERE list_id = ? AND phone = ?').run(why, listId, phone);
				const edits = lists.flatMap(({ listId, items }) => {
					const link = byList.get(listId);
					if (!link) return [];
					// Each list once, whatever was sent.
					byList.delete(listId);
					db.prepare('UPDATE reminder_links SET last_sync = ?, lost = NULL WHERE list_id = ?').run(
						new Date().toISOString(),
						listId,
					);
					return mergeList(db, link, items);
				});
				if (wake)
					db.prepare('UPDATE reminder_links SET wake_token = ?, wake_sandbox = ? WHERE phone = ?').run(
						wake.token,
						wake.sandbox ? 1 : 0,
						phone,
					);
				return { edits, links: linksOf(phone).map(toLink) };
			})();
		},
	);

	// What the phone did with the changes it was handed.
	app.post<{ Params: { phone: string }; Body: ReminderEditResults }>(
		'/api/phone-reminders/:phone/edits',
		{ schema: { body: schemaOf(ReminderEditResults) }, bodyLimit: 8 * 1024 * 1024 },
		async (req, reply) => {
			const links = linksOf(req.params.phone);
			if (!links.length) return reply.code(404).send({ error: 'Not found' });
			if (notTheirs(req, links)) return reply.code(403).send(someoneElses);
			return { saved: db.transaction(() => takeResults(db, req.params.phone, req.body.results))() };
		},
	);

	// Something changed here that the phone may have to save: its list, or a meal plan's reminders on To do.
	// (The phone's own sends don't count.)
	app.addHook('onResponse', async (req, reply) => {
		const route = req.routeOptions.url ?? '';
		if (req.method === 'GET' || reply.statusCode >= 300 || !/^\/api\/(lists|meals|recipes)(\/|$)/.test(route)) return;
		if (db.prepare('SELECT 1 FROM reminder_links LIMIT 1').get()) onChanged?.();
	});
}
