import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import { schemaOf } from './schemas.ts';
import { listFor, PackListInput, PackListPatch, toWords, type PackItem, type PackList } from '../shared/packLists.ts';

// Saved pack lists: an event's list (checklists.ts) kept to use on others. An event gets a copy, so
// changing a saved list leaves the events that have it alone. One with words is added by itself to
// events coming up with one of them in the title, a team calendar's separate games too. Never over a
// list someone made or took off: event_packed says which series have had theirs settled, and by whom.

const toList = (r: { id: string; name: string; words: string; items: string }): PackList => ({
	id: r.id,
	name: r.name,
	words: JSON.parse(r.words) as string[],
	items: JSON.parse(r.items) as PackItem[],
});

export const packLists = (db: DB): PackList[] =>
	(db.prepare('SELECT * FROM pack_lists ORDER BY name COLLATE NOCASE').all() as Parameters<typeof toList>[0][]).map(
		toList,
	);

/** A series' list is as someone made it (or took it off): nothing is added to it by itself after this. */
export function markPacked(db: DB, calendarId: string, key: string) {
	db.prepare(
		`INSERT INTO event_packed (calendar_id, series_key, auto) VALUES (?, ?, 0)
    ON CONFLICT (calendar_id, series_key) DO UPDATE SET auto = 0`,
	).run(calendarId, key);
}

/** Every write this database had made when its events were last looked over, and when that was. */
const looked = new WeakMap<DB, { writes: number; at: number }>();
const LOOK_AGAIN_MS = 3_600_000;

/**
 * Adds saved lists to the events coming up whose titles call for one. Looked over again only after
 * something was written (an event added, a sync, a list saved), so asking often costs next to nothing.
 */
export function packEvents(db: DB, now = new Date()) {
	const writes = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
	const last = looked.get(db);
	if (last?.writes === writes() && Math.abs(now.getTime() - last.at) < LOOK_AGAIN_MS) return;
	const lists = packLists(db).filter((l) => l.words.length && l.items.length);
	if (lists.length) {
		const events = db
			.prepare(
				`SELECT DISTINCT e.calendar_id, COALESCE(e.series_id, e.id) AS key, e.title FROM events e
        WHERE e.end > ? AND e.sync_state != 'pending_delete'
          AND e.calendar_id NOT IN (SELECT id FROM calendars WHERE hidden = 1)
          AND NOT EXISTS (SELECT 1 FROM event_packed p
            WHERE p.calendar_id = e.calendar_id AND p.series_key = COALESCE(e.series_id, e.id))
        ORDER BY e.start`,
			)
			// By the day, so an all-day one compares too: one that ended earlier today is in here as well.
			.all(now.toISOString().slice(0, 10)) as { calendar_id: string; key: string; title: string }[];
		const mark = db.prepare('INSERT OR IGNORE INTO event_packed (calendar_id, series_key, auto) VALUES (?, ?, 1)');
		const add = db.prepare(
			'INSERT INTO event_checklist (id, calendar_id, series_key, title, picture, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
		);
		db.transaction(() => {
			for (const e of events) {
				const list = listFor(e.title, lists);
				// A series whose days have different titles is only filled by the first.
				if (!list || !mark.run(e.calendar_id, e.key).changes) continue;
				list.items.forEach((x, i) => add.run(randomUUID(), e.calendar_id, e.key, x.title, x.picture, i));
			}
		})();
	}
	looked.set(db, { writes: writes(), at: now.getTime() });
}

export function registerPackLists(app: FastifyInstance, db: DB) {
	const tidy = (name: string) => name.trim().replace(/\s+/g, ' ');

	app.get('/api/pack-lists', async () => packLists(db));

	app.post<{ Body: PackListInput }>(
		'/api/pack-lists',
		{ schema: { body: schemaOf(PackListInput) } },
		async (req, reply) => {
			const name = tidy(req.body.name);
			const items = req.body.items
				.map((x): PackItem => ({ title: x.title.trim(), picture: x.picture || null }))
				.filter((x) => x.title);
			if (!name) return reply.code(400).send({ error: 'A name is needed' });
			if (!items.length) return reply.code(400).send({ error: 'Nothing on the list yet' });
			db.prepare(
				`INSERT INTO pack_lists (id, name, words, items) VALUES (?, ?, ?, ?)
        ON CONFLICT (name) DO UPDATE SET name = excluded.name, words = excluded.words, items = excluded.items`,
			).run(randomUUID(), name, JSON.stringify(toWords(req.body.words.join(','))), JSON.stringify(items));
			reply.code(201);
			return packLists(db);
		},
	);

	app.put<{ Params: { id: string }; Body: PackListPatch }>(
		'/api/pack-lists/:id',
		{ schema: { body: schemaOf(PackListPatch) } },
		async (req, reply) => {
			const name = tidy(req.body.name);
			if (!name) return reply.code(400).send({ error: 'A name is needed' });
			if (db.prepare('SELECT 1 FROM pack_lists WHERE name = ? AND id != ?').get(name, req.params.id))
				return reply.code(409).send({ error: 'There is already a pack list with that name' });
			const done = db
				.prepare('UPDATE pack_lists SET name = ?, words = ? WHERE id = ?')
				.run(name, JSON.stringify(toWords(req.body.words.join(','))), req.params.id);
			if (!done.changes) return reply.code(404).send({ error: 'Pack list not found' });
			return packLists(db);
		},
	);

	// The events that have it keep their copies.
	app.delete<{ Params: { id: string } }>('/api/pack-lists/:id', async (req, reply) => {
		if (!db.prepare('DELETE FROM pack_lists WHERE id = ?').run(req.params.id).changes)
			return reply.code(404).send({ error: 'Pack list not found' });
		return packLists(db);
	});
}
