import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import { schemaOf } from './schemas.ts';
import { markPacked } from './packLists.ts';
import {
	ChecklistAdd,
	ChecklistInput,
	ChecklistPatch,
	ChecklistTick,
	LIST_FULL,
	MOST_ITEMS,
	type CalEvent,
	type ChecklistItem,
} from '../shared/events.ts';
import type { z } from 'zod';

// What to bring: an event's checklist (the jiu jitsu bag: belt, gi, snack). The list belongs to its
// series (every repeat), like a special mark or a flyer, so it works for synced events too; ticks
// belong to one time it happens (its start), so they start fresh every week.

/** An event's checklist (alias `e`), in order, with this time's ticks: a JSON array. */
export const CHECKLIST_SQL = `(SELECT json_group_array(json_object('id', c.id, 'title', c.title, 'picture', c.picture,
    'done', EXISTS (SELECT 1 FROM event_checklist_ticks t WHERE t.item_id = c.id AND t.occurrence = e.start)))
  FROM (SELECT * FROM event_checklist c WHERE c.calendar_id = e.calendar_id AND c.series_key = COALESCE(e.series_id, e.id)
    ORDER BY c.sort_order) c)`;

export const toChecklist = (json: string): ChecklistItem[] =>
	(JSON.parse(json) as (Omit<ChecklistItem, 'done'> & { done: number })[]).map((x) => ({ ...x, done: !!x.done }));

/** A new event's list, saved with it; answers with each thing and the id it got. */
export function addChecklist<T extends ChecklistInput['items'][number]>(db: DB, eventId: string, items: T[]) {
	const ev = db.prepare('SELECT calendar_id, COALESCE(series_id, id) AS key FROM events WHERE id = ?').get(eventId) as
		{ calendar_id: string; key: string } | undefined;
	const listed = items.filter((x) => x.title.trim());
	if (!ev || !listed.length) return [];
	const add = db.prepare(
		'INSERT INTO event_checklist (id, calendar_id, series_key, title, picture, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
	);
	const added = listed.map((item) => ({ id: randomUUID() as string, item }));
	db.transaction(() => {
		added.forEach(({ id, item: x }, i) => add.run(id, ev.calendar_id, ev.key, x.title.trim(), x.picture || null, i));
		markPacked(db, ev.calendar_id, ev.key);
	})();
	return added;
}

/** Takes a deleted wall event's checklist with it (a wall event's series is itself). */
export function dropChecklist(db: DB, eventId: string) {
	db.prepare(`DELETE FROM event_checklist WHERE calendar_id = 'local' AND series_key = ?`).run(eventId);
	db.prepare(`DELETE FROM event_packed WHERE calendar_id = 'local' AND series_key = ?`).run(eventId);
}

/**
 * Ticks go along when an event's moved: called before anything moves, it answers with what to call after.
 * (Ticks are by start; the event keeps its id.) Only what's to come, and since yesterday.
 */
export function holdTicks(db: DB) {
	const since = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
	const held = db
		.prepare(
			`SELECT t.item_id AS item, t.occurrence AS was, e.id FROM event_checklist_ticks t
      JOIN event_checklist c ON c.id = t.item_id
      JOIN events e ON e.calendar_id = c.calendar_id AND COALESCE(e.series_id, e.id) = c.series_key AND e.start = t.occurrence
      WHERE t.occurrence >= ?`,
		)
		.all(since) as { item: string; was: string; id: string }[];
	return () => {
		const startOf = db.prepare('SELECT start FROM events WHERE id = ?').pluck();
		const moved = held
			.map((h) => ({ ...h, start: startOf.get(h.id) as string | undefined }))
			.filter((h): h is typeof h & { start: string } => !!h.start && h.start !== h.was);
		// All off before any's put on: one day's new time can be another's old one.
		for (const h of moved)
			db.prepare('DELETE FROM event_checklist_ticks WHERE item_id = ? AND occurrence = ?').run(h.item, h.was);
		for (const h of moved)
			// (The item can have gone to another series meanwhile, or gone.)
			db.prepare(
				`INSERT OR IGNORE INTO event_checklist_ticks (item_id, occurrence)
        SELECT id, ? FROM event_checklist WHERE id = ?`,
			).run(h.start, h.item);
	};
}

/** Checklist routes; `getEvent` answers with the event as the events routes do. */
export function registerChecklists(app: FastifyInstance, db: DB, getEvent: (id: string) => CalEvent) {
	const eventOf = (id: string) =>
		db.prepare('SELECT calendar_id, COALESCE(series_id, id) AS key, start FROM events WHERE id = ?').get(id) as
			{ calendar_id: string; key: string; start: string } | undefined;

	// The whole list, in order (every repeat): items kept by id keep their ticks, new ones have none.
	app.put<{ Params: { id: string }; Body: ChecklistInput }>(
		'/api/events/:id/checklist',
		{ schema: { body: schemaOf(ChecklistInput) } },
		async (req, reply) => {
			const ev = eventOf(req.params.id);
			if (!ev) return reply.code(404).send({ error: 'Event not found' });
			const had = new Set(
				(
					db
						.prepare('SELECT id FROM event_checklist WHERE calendar_id = ? AND series_key = ?')
						.all(ev.calendar_id, ev.key) as { id: string }[]
				).map((r) => r.id),
			);
			db.transaction(() => {
				const keep = new Set<string>();
				req.body.items.forEach((item, i) => {
					const title = item.title.trim();
					if (!title) return;
					const picture = item.picture || null;
					if (item.id && had.has(item.id) && !keep.has(item.id)) {
						keep.add(item.id);
						db.prepare('UPDATE event_checklist SET title = ?, picture = ?, sort_order = ? WHERE id = ?').run(
							title,
							picture,
							i,
							item.id,
						);
					} else {
						db.prepare(
							'INSERT INTO event_checklist (id, calendar_id, series_key, title, picture, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
						).run(randomUUID(), ev.calendar_id, ev.key, title, picture, i);
					}
				});
				markPacked(db, ev.calendar_id, ev.key);
				for (const id of had) if (!keep.has(id)) db.prepare('DELETE FROM event_checklist WHERE id = ?').run(id);
			})();
			return getEvent(req.params.id);
		},
	);

	// One thing at a time, so two people changing a list at once keep each other's.
	app.post<{ Params: { id: string }; Body: z.infer<typeof ChecklistAdd> }>(
		'/api/events/:id/checklist',
		{ schema: { body: schemaOf(ChecklistAdd) } },
		async (req, reply) => {
			const ev = eventOf(req.params.id);
			if (!ev) return reply.code(404).send({ error: 'Event not found' });
			const items = req.body.items.filter((x) => x.title.trim());
			const { n, last } = db
				.prepare(
					`SELECT COUNT(*) AS n, COALESCE(MAX(sort_order), -1) AS last FROM event_checklist
          WHERE calendar_id = ? AND series_key = ?`,
				)
				.get(ev.calendar_id, ev.key) as { n: number; last: number };
			if (n + items.length > MOST_ITEMS) return reply.code(400).send({ error: LIST_FULL });
			db.transaction(() => {
				const add = db.prepare(
					'INSERT INTO event_checklist (id, calendar_id, series_key, title, picture, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
				);
				items.forEach((x, i) =>
					add.run(randomUUID(), ev.calendar_id, ev.key, x.title.trim(), x.picture || null, last + 1 + i),
				);
				markPacked(db, ev.calendar_id, ev.key);
			})();
			return getEvent(req.params.id);
		},
	);
	app.patch<{ Params: { id: string; itemId: string }; Body: z.infer<typeof ChecklistPatch> }>(
		'/api/events/:id/checklist/:itemId',
		{ schema: { body: schemaOf(ChecklistPatch) } },
		async (req, reply) => {
			const ev = eventOf(req.params.id);
			const item =
				ev &&
				(db
					.prepare('SELECT title, picture FROM event_checklist WHERE id = ? AND calendar_id = ? AND series_key = ?')
					.get(req.params.itemId, ev.calendar_id, ev.key) as { title: string; picture: string | null } | undefined);
			if (!ev || !item) return reply.code(404).send({ error: "It's not on the list any more" });
			const { title, picture } = req.body;
			db.prepare('UPDATE event_checklist SET title = ?, picture = ? WHERE id = ?').run(
				title?.trim() || item.title,
				picture === undefined ? item.picture : picture || null,
				req.params.itemId,
			);
			markPacked(db, ev.calendar_id, ev.key);
			return getEvent(req.params.id);
		},
	);
	app.delete<{ Params: { id: string; itemId: string } }>('/api/events/:id/checklist/:itemId', async (req, reply) => {
		const ev = eventOf(req.params.id);
		if (!ev) return reply.code(404).send({ error: 'Event not found' });
		db.prepare('DELETE FROM event_checklist WHERE id = ? AND calendar_id = ? AND series_key = ?').run(
			req.params.itemId,
			ev.calendar_id,
			ev.key,
		);
		markPacked(db, ev.calendar_id, ev.key);
		return getEvent(req.params.id);
	});

	// Ticked or not, for this time it happens only.
	app.put<{ Params: { id: string; itemId: string }; Body: z.infer<typeof ChecklistTick> }>(
		'/api/events/:id/checklist/:itemId',
		{ schema: { body: schemaOf(ChecklistTick) } },
		async (req, reply) => {
			const ev = eventOf(req.params.id);
			const item =
				ev &&
				db
					.prepare('SELECT 1 FROM event_checklist WHERE id = ? AND calendar_id = ? AND series_key = ?')
					.get(req.params.itemId, ev.calendar_id, ev.key);
			if (!ev || !item) return reply.code(404).send({ error: 'Not on this checklist' });
			if (req.body.done)
				db.prepare('INSERT OR IGNORE INTO event_checklist_ticks (item_id, occurrence) VALUES (?, ?)').run(
					req.params.itemId,
					ev.start,
				);
			else
				db.prepare('DELETE FROM event_checklist_ticks WHERE item_id = ? AND occurrence = ?').run(
					req.params.itemId,
					ev.start,
				);
			return getEvent(req.params.id);
		},
	);
}
