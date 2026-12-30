import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import { isDay, noneOrMember, schemaOf } from './schemas.ts';
import { LIVE_TIMES, liveAnswer, memberAsking, setShopping, shoppersOf, type LiveTimes } from './shopping.ts';
import {
	ListItemInput,
	ListItemPatch,
	ListName,
	ListPatch,
	type LiveLists,
	type SprigItem,
	type SprigList,
} from '../shared/lists.ts';
import { Shopping } from '../shared/shopping.ts';

// Lists kept in Sprig itself: groceries, to-dos, packing. No Reminders Shortcut needed (that's
// reminders.ts, whose lists show beside these). An item can say when (a reminder, due that day or at
// a time) and who it's for, and sit under a section: the recipe it was added for. Anyone adds and
// ticks; naming, deleting and the when and who are a parent's (auth.ts).
//
// Shopping together (shopping.ts): people shopping from the same list turn it on, and while it's on
// their phones ask /api/lists/live, which answers as soon as anything on the lists changes (a tick on
// the other phone, say), so two people don't pick up the same thing.

/** A when: a day (YYYY-MM-DD) or an instant. */
const validDue = (d: string) => isDay(d) || !Number.isNaN(Date.parse(d));

interface ListRow {
	id: string;
	title: string;
	created_at: string;
	sort_unchecked: number;
}
export interface ItemRow {
	id: string;
	list_id: string;
	title: string;
	done: number;
	due: string | null;
	member_id: string | null;
	section: string | null;
	created_at: string;
	done_at: string | null;
	done_by: string | null;
	/** When its name, tick or when last changed; null: not since it was added. */
	updated_at: string | null;
}

export const tidy = (s: string) => s.trim().replace(/\s+/g, ' ');
const toItem = (r: ItemRow): SprigItem => ({
	id: r.id,
	title: r.title,
	done: r.done === 1,
	due: r.due,
	memberId: r.member_id,
	section: r.section,
	doneAt: r.done_at,
	doneBy: r.done_at ? r.done_by : null,
});

/** Every list with its items in the order they were added (the page sorts a list that sorts unchecked first). */
function allLists(db: DB): SprigList[] {
	const lists = db.prepare('SELECT * FROM lists ORDER BY created_at').all() as ListRow[];
	const items = db.prepare('SELECT * FROM list_items ORDER BY created_at').all() as ItemRow[];
	return lists.map((l) => ({
		id: l.id,
		title: l.title,
		items: items.filter((i) => i.list_id === l.id).map(toItem),
		sortUnchecked: l.sort_unchecked === 1,
		shopping: shoppersOf(db, `list:${l.id}`),
	}));
}

/** Its alerts were sent (push.ts): forgotten, so it can alert again. */
export const forgetAlerts = (db: DB, itemId: string) =>
	db.prepare(`DELETE FROM push_sent WHERE key LIKE ? ESCAPE '\\'`).run(`item:${itemId.replace(/[\\%_]/g, '\\$&')}:%`);

/** Changes an item as `b` says (already tidied and checked); `by`: who ticked it, if this ticks it. */
export function setItem(db: DB, row: ItemRow, b: ListItemPatch, by: string | null) {
	const done = b.done ?? row.done === 1;
	// Ticked now: by whoever's asking (kept while it stays ticked).
	const doneBy = done && row.done !== 1 ? by : done ? row.done_by : null;
	// Unticked: its alert can come again. On a list sorting unchecked first, it goes to the end of the
	// unchecked ones, as if just added; otherwise it stays where it is.
	const unticked = !done && row.done === 1;
	if (unticked) forgetAlerts(db, row.id);
	const moves =
		unticked &&
		(db.prepare('SELECT sort_unchecked FROM lists WHERE id = ?').get(row.list_id) as ListRow).sort_unchecked === 1;
	db.prepare(
		`UPDATE list_items SET title = ?, done = ?, due = ?, member_id = ?, section = ?, done_by = ?,
      done_at = CASE WHEN ? THEN COALESCE(done_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) END,
      created_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE created_at END WHERE id = ?`,
	).run(
		b.title ?? row.title,
		done ? 1 : 0,
		b.due !== undefined ? b.due : row.due,
		b.memberId !== undefined ? b.memberId : row.member_id,
		b.section !== undefined ? b.section : row.section,
		doneBy,
		done ? 1 : 0,
		moves ? 1 : 0,
		row.id,
	);
}

export function registerLists(app: FastifyInstance, db: DB, live: LiveTimes = LIVE_TIMES) {
	app.get('/api/lists', async () => allLists(db));

	// Shopping together from a list: on (for two hours, or until it's turned off), or off.
	app.put<{ Params: { id: string }; Body: Shopping }>(
		'/api/lists/:id/shopping',
		{ schema: { body: schemaOf(Shopping) } },
		async (req, reply) => {
			if (!db.prepare('SELECT 1 FROM lists WHERE id = ?').get(req.params.id))
				return reply.code(404).send({ error: 'List not found' });
			setShopping(db, `list:${req.params.id}`, memberAsking(db, req.raw.viewer), req.body.on);
			return allLists(db);
		},
	);

	// The lists as soon as they're not as the stamp says (straight away if they already aren't), or as
	// they are after a while (shopping.ts). Asked over and over while shopping together.
	app.get<{ Querystring: { stamp?: string } }>('/api/lists/live', async (req, reply): Promise<LiveLists> => {
		const { stamp, value } = await liveAnswer(
			() => allLists(db),
			req.query.stamp,
			reply,
			live,
			() => db.open,
		);
		return { stamp, lists: value };
	});

	app.post<{ Body: ListName }>(
		'/api/lists',
		{
			schema: { body: schemaOf(ListName) },
		},
		async (req, reply) => {
			const title = tidy(req.body.title);
			if (!title) return reply.code(400).send({ error: 'A name is needed' });
			const taken = db.prepare('SELECT 1 FROM lists WHERE title = ? COLLATE NOCASE').get(title);
			if (taken) return reply.code(409).send({ error: 'There is already a list with that name' });
			db.prepare('INSERT INTO lists (id, title) VALUES (?, ?)').run(randomUUID(), title);
			reply.code(201);
			return allLists(db);
		},
	);

	app.patch<{ Params: { id: string }; Body: ListPatch }>(
		'/api/lists/:id',
		{
			schema: { body: schemaOf(ListPatch) },
		},
		async (req, reply) => {
			const row = db.prepare('SELECT * FROM lists WHERE id = ?').get(req.params.id) as ListRow | undefined;
			if (!row) return reply.code(404).send({ error: 'List not found' });
			const title = req.body.title === undefined ? row.title : tidy(req.body.title);
			if (!title) return reply.code(400).send({ error: 'A name is needed' });
			if (db.prepare('SELECT 1 FROM lists WHERE title = ? COLLATE NOCASE AND id != ?').get(title, row.id)) {
				return reply.code(409).send({ error: 'There is already a list with that name' });
			}
			const sort = req.body.sortUnchecked ?? row.sort_unchecked === 1;
			db.prepare('UPDATE lists SET title = ?, sort_unchecked = ? WHERE id = ?').run(title, sort ? 1 : 0, row.id);
			return allLists(db);
		},
	);

	app.delete<{ Params: { id: string } }>('/api/lists/:id', async (req, reply) => {
		if (!db.prepare('DELETE FROM lists WHERE id = ?').run(req.params.id).changes)
			return reply.code(404).send({ error: 'List not found' });
		db.prepare('DELETE FROM shopping WHERE target = ?').run(`list:${req.params.id}`);
		return allLists(db);
	});

	// Done items off the list, for good.
	app.delete<{ Params: { id: string } }>('/api/lists/:id/done', async (req) => {
		db.prepare('DELETE FROM list_items WHERE list_id = ? AND done = 1').run(req.params.id);
		return allLists(db);
	});

	app.post<{ Params: { id: string }; Body: ListItemInput }>(
		'/api/lists/:id/items',
		{
			schema: { body: schemaOf(ListItemInput) },
		},
		async (req, reply) => {
			const { due, memberId } = req.body;
			const section = req.body.section && tidy(req.body.section);
			const title = tidy(req.body.title);
			if (!title) return reply.code(400).send({ error: 'A name is needed' });
			if (!db.prepare('SELECT 1 FROM lists WHERE id = ?').get(req.params.id))
				return reply.code(404).send({ error: 'List not found' });
			if (due && !validDue(due)) return reply.code(400).send({ error: 'When should be a day or a time' });
			if (!noneOrMember(db, memberId)) return reply.code(400).send({ error: 'Unknown member' });
			db.prepare('INSERT INTO list_items (id, list_id, title, due, member_id, section) VALUES (?, ?, ?, ?, ?, ?)').run(
				randomUUID(),
				req.params.id,
				title,
				due,
				memberId,
				section || null,
			);
			reply.code(201);
			return allLists(db);
		},
	);

	// Tick or untick (anyone); rename, when and who (a parent).
	app.patch<{ Params: { id: string }; Body: ListItemPatch }>(
		'/api/lists/items/:id',
		{
			schema: { body: schemaOf(ListItemPatch, { minProperties: 1 }) },
		},
		async (req, reply) => {
			const row = db.prepare('SELECT * FROM list_items WHERE id = ?').get(req.params.id) as ItemRow | undefined;
			if (!row) return reply.code(404).send({ error: 'Item not found' });
			const b = req.body;
			if (b.title !== undefined && !tidy(b.title)) return reply.code(400).send({ error: 'A name is needed' });
			if (b.due && !validDue(b.due)) return reply.code(400).send({ error: 'When should be a day or a time' });
			if (!noneOrMember(db, b.memberId)) return reply.code(400).send({ error: 'Unknown member' });
			const by = memberAsking(db, req.raw.viewer);
			setItem(
				db,
				row,
				{
					...b,
					...(b.title !== undefined && { title: tidy(b.title) }),
					...(b.section !== undefined && { section: (b.section && tidy(b.section)) || null }),
				},
				by,
			);
			return allLists(db);
		},
	);

	app.delete<{ Params: { id: string } }>('/api/lists/items/:id', async (req, reply) => {
		if (!db.prepare('DELETE FROM list_items WHERE id = ?').run(req.params.id).changes)
			return reply.code(404).send({ error: 'Item not found' });
		forgetAlerts(db, req.params.id);
		return allLists(db);
	});
}
