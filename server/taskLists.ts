import type { FastifyInstance } from 'fastify';
import type { DB } from './db.ts';
import { memberExists } from './schemas.ts';
import { earned } from './rewards.ts';
import { HOUSEHOLD_LIST, type TaskLists } from '../shared/tasks.ts';

// Who has a task list (a card on the Tasks page): a person's id, or HOUSEHOLD_LIST. A list is there because
// someone made it, empty or not; giving someone a task, a goal or a potty chart makes theirs, and kids start
// with one. Tasks for everyone show on the lists there are, and never make one.

/** Makes a list, if there isn't one. */
export const ensureList = (db: DB, owner: string) =>
	db.prepare('INSERT OR IGNORE INTO task_lists (owner) VALUES (?)').run(owner);

export function registerTaskLists(app: FastifyInstance, db: DB) {
	const known = (owner: string) => owner === HOUSEHOLD_LIST || memberExists(db, owner);

	// A kid's own device doesn't get the household's.
	app.get('/api/task-lists', async (req): Promise<TaskLists> =>
		(db.prepare('SELECT owner FROM task_lists ORDER BY created_at, rowid').all() as { owner: string }[])
			.map((r) => r.owner)
			.filter((o) => o !== HOUSEHOLD_LIST || req.raw.viewer?.role !== 'kid'),
	);

	app.put<{ Params: { owner: string } }>('/api/task-lists/:owner', async (req, reply) => {
		if (!known(req.params.owner)) return reply.code(404).send({ error: 'Unknown member' });
		ensureList(db, req.params.owner);
		return reply.code(204).send();
	});

	// The list, its tasks and goals, and their ticks, for good. Tasks for everyone (and ticks on them) stay, and so
	// do the stars it earned: they're carried forward, as when old history goes (retention.ts).
	app.delete<{ Params: { owner: string } }>('/api/task-lists/:owner', async (req, reply) => {
		const { owner } = req.params;
		const gone = db.transaction(() => {
			if (!db.prepare('DELETE FROM task_lists WHERE owner = ?').run(owner).changes) return false;
			if (owner === HOUSEHOLD_LIST) db.prepare('DELETE FROM tasks WHERE household = 1').run();
			else {
				const ids = (db.prepare('SELECT id FROM members').all() as { id: string }[]).map((r) => r.id);
				// Whoever ticked them: a task can have been someone else's before.
				const had = new Map(ids.map((id) => [id, earned(db, id)]));
				db.prepare('DELETE FROM tasks WHERE member_id = ?').run(owner);
				for (const id of ids) {
					const lost = had.get(id)! - earned(db, id);
					if (lost) db.prepare('UPDATE members SET carried_stars = carried_stars + ? WHERE id = ?').run(lost, id);
				}
			}
			return true;
		})();
		return gone ? reply.code(204).send() : reply.code(404).send({ error: 'List not found' });
	});
}
