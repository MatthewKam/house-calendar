import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import { memberExists, noneOrMember, schemaOf } from './schemas.ts';
import { kidIds } from './privacy.ts';
import { ensureList } from './taskLists.ts';
import { bucket, coverShortfall } from './rewards.ts';
import { localDay } from './stages.ts';
import {
	HOUSEHOLD_LIST,
	TaskDoneParams,
	TaskDoneRange,
	TaskInput,
	TaskOrder,
	TaskPatch,
	type Task,
	type TaskCategory,
	type TaskDone,
	type TaskTime,
} from '../shared/tasks.ts';
import type { z } from 'zod';

/** Goals on a kid's list at once, counting ones for everyone. */
export const MAX_GOALS = 5;
interface TaskRow {
	id: string;
	title: string;
	member_id: string | null;
	days: string;
	sort_order: number;
	created_at: string;
	time: TaskTime | null;
	category: TaskCategory;
	required: number;
	points: number;
	icon: string | null;
	due_by: string | null;
	once: number;
	keep: number;
	household: number;
	alert: string | null;
	alert_set: string | null;
}
/** Tasks are always required; goals never are, and only goals carry points. */
function rules(category: TaskCategory, points: number) {
	const req = category !== 'bonus';
	return { required: req, points: req ? 0 : points };
}

/** `doneOn`: for a one-time task, the day each person did it (it's off their list after that day). */
const toTask = (r: TaskRow, doneOn: Record<string, string> = {}): Task => ({
	id: r.id,
	title: r.title,
	memberId: r.member_id,
	sortOrder: r.sort_order,
	createdAt: r.created_at,
	days: [...r.days].map(Number),
	time: r.time,
	category: r.category,
	required: r.required === 1,
	points: r.points,
	icon: r.icon,
	dueBy: r.due_by,
	once: r.once === 1,
	keep: r.keep === 1,
	household: r.household === 1,
	alert: r.alert,
	doneOn,
});
/** A one-time task is on the list every day until it's done, so its weekdays are all of them. */
const ALL_DAYS = '0123456';
const daysText = (days: number[]) => [...new Set(days)].sort().join('');

export function registerTasks(app: FastifyInstance, db: DB) {
	const KIDS_ONLY = 'Goals are for kids.';
	/** Goals are a kid's, or (no one) all the kids': grown-ups earn no stars. */
	const goalFor = (memberId: string | null) => !memberId || kidIds(db).has(memberId);
	const NO_GOAL = "A household task can't be a goal.";
	const ONE_OWNER = "A household task isn't one person's.";
	const NEEDS_DAY = 'Pick the day it has to be done by.';
	const ALERT_DAY = 'Pick the day for the reminder.';
	/** Whose one-time tasks stay until they're done: the household's, and a grown-up's. */
	const stays = (memberId: string | null, household: boolean) => household || (!!memberId && !kidIds(db).has(memberId));
	const GOALS_FULL = `That's ${MAX_GOALS} goals already. Remove one to add another.`;
	/**
	 * Whether one more goal for `memberId` (null: all the kids) would be over MAX_GOALS on someone's list,
	 * not counting `except` (the goal being changed) or one-time goals that are over.
	 */
	function tooManyGoals(memberId: string | null, except = '') {
		const count = (m: string) =>
			(
				db
					.prepare(
						`SELECT COUNT(*) n FROM tasks WHERE required = 0 AND id != ?
      AND (member_id = ? OR member_id IS NULL) AND (due_by IS NULL OR due_by >= ?)`,
					)
					.get(except, m, localDay()) as { n: number }
			).n;
		const ids = memberId ? [memberId] : [...kidIds(db)];
		return ids.some((m) => count(m) >= MAX_GOALS);
	}

	const get = (id: string) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;

	/** Every task in order, each one-time task with when each person first did it. */
	function listTasks() {
		const doneOn = new Map<string, Record<string, string>>();
		for (const d of db
			.prepare(
				`SELECT d.task_id, d.member_id, MIN(d.day) AS day FROM task_done d
      JOIN tasks t ON t.id = d.task_id WHERE t.once = 1 GROUP BY d.task_id, d.member_id`,
			)
			.all() as { task_id: string; member_id: string; day: string }[]) {
			doneOn.set(d.task_id, { ...doneOn.get(d.task_id), [d.member_id]: d.day });
		}
		return (db.prepare('SELECT * FROM tasks ORDER BY sort_order, created_at').all() as TaskRow[]).map((r) =>
			toTask(r, doneOn.get(r.id)),
		);
	}

	// A kid's own device doesn't get the household's: they're for grown-ups.
	app.get('/api/tasks', async (req) => listTasks().filter((t) => !t.household || req.raw.viewer?.role !== 'kid'));

	app.post<{ Body: TaskInput }>(
		'/api/tasks',
		{
			schema: { body: schemaOf(TaskInput) },
		},
		async (req, reply) => {
			if (!noneOrMember(db, req.body.memberId)) return reply.code(400).send({ error: 'Unknown member' });
			const id = randomUUID();
			const next = (db.prepare('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM tasks').get() as { n: number }).n;
			const { category, dueBy, household, memberId } = req.body;
			const once = req.body.once ?? !!dueBy;
			if (household && memberId) return reply.code(400).send({ error: ONE_OWNER });
			if (household && category === 'bonus') return reply.code(400).send({ error: NO_GOAL });
			const keep = once && stays(memberId, household);
			if (once && !keep && !dueBy) return reply.code(400).send({ error: NEEDS_DAY });
			// Goals are for any day they do them: no alert.
			const alert = category === 'bonus' ? null : req.body.alert;
			if (alert && once && !dueBy) return reply.code(400).send({ error: ALERT_DAY });
			const r = rules(category, req.body.points);
			if (!r.required && !goalFor(req.body.memberId)) return reply.code(400).send({ error: KIDS_ONLY });
			if (!r.required && tooManyGoals(req.body.memberId)) return reply.code(409).send({ error: GOALS_FULL });
			db.prepare(
				`INSERT INTO tasks (id, title, member_id, days, sort_order, time, category, required, points, icon, due_by,
                once, keep, household, alert, alert_set)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				id,
				req.body.title.trim(),
				req.body.memberId,
				once ? ALL_DAYS : daysText(req.body.days),
				next,
				req.body.time,
				category,
				r.required ? 1 : 0,
				r.points,
				req.body.icon || null,
				once ? dueBy : null,
				once ? 1 : 0,
				keep ? 1 : 0,
				household ? 1 : 0,
				alert,
				alert && new Date().toISOString(),
			);
			if (household || memberId) ensureList(db, household ? HOUSEHOLD_LIST : memberId!);
			reply.code(201);
			return toTask(get(id)!);
		},
	);

	app.patch<{ Params: { id: string }; Body: TaskPatch }>(
		'/api/tasks/:id',
		{
			schema: { body: schemaOf(TaskPatch, { minProperties: 1 }) },
		},
		async (req, reply) => {
			const row = get(req.params.id);
			if (!row) return reply.code(404).send({ error: 'Task not found' });
			const title = req.body.title ?? row.title;
			const memberId = req.body.memberId === undefined ? row.member_id : req.body.memberId;
			if (!noneOrMember(db, memberId)) return reply.code(400).send({ error: 'Unknown member' });
			// Given to someone, it isn't the household's any more.
			const household = req.body.household ?? (row.household === 1 && !memberId);
			if (household && memberId) return reply.code(400).send({ error: ONE_OWNER });
			const asked = req.body.dueBy === undefined ? row.due_by : req.body.dueBy;
			// An app from before `once` sends just the due day: one that's the same changes nothing.
			const once = req.body.once ?? (asked === row.due_by ? row.once === 1 : !!asked);
			const dueBy = once ? asked : null;
			// Nothing about that changed: as it was (a grown-up's from before, already over, stays over).
			const same =
				memberId === row.member_id &&
				household === (row.household === 1) &&
				once === (row.once === 1) &&
				dueBy === row.due_by;
			const keep = same ? row.keep === 1 : once && stays(memberId, household);
			if (once && !keep && !dueBy) return reply.code(400).send({ error: NEEDS_DAY });
			const days = once ? ALL_DAYS : req.body.days ? daysText(req.body.days) : row.days;
			const time = req.body.time === undefined ? row.time : req.body.time;
			const icon = req.body.icon === undefined ? row.icon : req.body.icon || null;
			const category = req.body.category ?? row.category;
			if (household && category === 'bonus') return reply.code(400).send({ error: NO_GOAL });
			const r = rules(category, req.body.points ?? row.points);
			// A grown-up's goal from before can still be changed, but not given to one or made theirs anew.
			const newlyTheirs = row.category !== 'bonus' || memberId !== row.member_id;
			if (!r.required && newlyTheirs && !goalFor(memberId)) return reply.code(400).send({ error: KIDS_ONLY });
			if (!r.required && tooManyGoals(memberId, row.id)) return reply.code(409).send({ error: GOALS_FULL });
			const alert = r.required ? (req.body.alert === undefined ? row.alert : req.body.alert) : null;
			if (alert && once && !dueBy) return reply.code(400).send({ error: ALERT_DAY });
			// When it goes off changed: from now on.
			const moved = alert !== row.alert || days !== row.days || dueBy !== row.due_by || once !== (row.once === 1);
			const alertSet = alert && (moved ? new Date().toISOString() : row.alert_set);
			db.transaction(() => {
				db.prepare(
					'UPDATE tasks SET title = ?, member_id = ?, days = ?, time = ?, category = ?, required = ?, points = ?, icon = ?, due_by = ?, once = ?, keep = ?, household = ?, alert = ?, alert_set = ? WHERE id = ?',
				).run(
					title.trim(),
					memberId,
					days,
					time,
					category,
					r.required ? 1 : 0,
					r.points,
					icon,
					dueBy,
					once ? 1 : 0,
					keep ? 1 : 0,
					household ? 1 : 0,
					alert,
					alertSet,
					row.id,
				);
				// Given to someone (or the household): it's on their list.
				if (household !== (row.household === 1) || memberId !== row.member_id)
					if (household || memberId) ensureList(db, household ? HOUSEHOLD_LIST : memberId!);
				// Moved to one person: other people's ticks no longer belong to this task.
				if (memberId) db.prepare('DELETE FROM task_done WHERE task_id = ? AND member_id != ?').run(row.id, memberId);
			})();
			return toTask(get(row.id)!);
		},
	);

	app.delete<{ Params: { id: string } }>('/api/tasks/:id', async (req, reply) => {
		// Whoever earned stars from it; if some of those are already in jars, they come back out of them.
		const earners = (
			db.prepare('SELECT DISTINCT member_id FROM task_done WHERE task_id = ? AND points > 0').all(req.params.id) as {
				member_id: string;
			}[]
		).map((r) => r.member_id);
		const res = db.transaction(() => {
			const res = db.prepare('DELETE FROM tasks WHERE id = ?').run(req.params.id);
			earners.forEach((m) => coverShortfall(db, m));
			return res;
		})();
		if (res.changes === 0) return reply.code(404).send({ error: 'Task not found' });
		return reply.code(204).send();
	});

	// Check-offs between two local days, end exclusive.
	app.get<{ Querystring: z.infer<typeof TaskDoneRange> }>(
		'/api/tasks/done',
		{ schema: { querystring: schemaOf(TaskDoneRange) } },
		async (req): Promise<TaskDone[]> =>
			(
				db
					.prepare('SELECT task_id, member_id, day, points FROM task_done WHERE day >= ? AND day < ? ORDER BY day')
					.all(req.query.from, req.query.to) as { task_id: string; member_id: string; day: string; points: number }[]
			).map((r) => ({ taskId: r.task_id, memberId: r.member_id, day: r.day, points: r.points })),
	);

	// New order for tasks: ids in the order they should be listed. Others keep their place after them.
	app.put<{ Body: z.infer<typeof TaskOrder> }>(
		'/api/tasks/order',
		{ schema: { body: schemaOf(TaskOrder) } },
		async (req) => {
			const rest = (db.prepare('SELECT id FROM tasks ORDER BY sort_order, created_at').all() as { id: string }[])
				.map((r) => r.id)
				.filter((id) => !req.body.ids.includes(id));
			const set = db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');
			db.transaction(() => [...req.body.ids, ...rest].forEach((id, i) => set.run(i, id)))();
			return listTasks();
		},
	);

	// Check off (PUT) or un-check (DELETE) a task for one person on one day. Both are safe to repeat.
	type DoneParams = z.infer<typeof TaskDoneParams>;
	const doneParams = schemaOf(TaskDoneParams);
	/** Why this person, on this device, can't tick or untick a task (null: they can): the household's are for grown-ups. */
	function refusal(task: TaskRow, req: FastifyRequest<{ Params: DoneParams }>) {
		if (!task.household) return null;
		const viewer = req.raw.viewer;
		if (viewer && !viewer.parent)
			return { code: 403, error: "Locked: unlock with a guardian's PIN to change this", locked: true };
		if (kidIds(db).has(req.params.memberId)) return { code: 400, error: 'Household tasks are for grown-ups' };
		viewer?.stillParent();
		return null;
	}
	app.put<{ Params: DoneParams }>(
		'/api/tasks/:id/done/:memberId/:day',
		{ schema: { params: doneParams } },
		async (req, reply) => {
			const task = get(req.params.id);
			if (!task) return reply.code(404).send({ error: 'Task not found' });
			if (!memberExists(db, req.params.memberId)) return reply.code(400).send({ error: 'Unknown member' });
			if (task.member_id && task.member_id !== req.params.memberId) {
				return reply.code(400).send({ error: 'This task belongs to someone else' });
			}
			const no = refusal(task, req);
			if (no) {
				const { code, ...body } = no;
				return reply.code(code).send(body);
			}
			// The household's, ticked by someone else already: theirs stands.
			if (
				task.household &&
				db.prepare('SELECT 1 FROM task_done WHERE task_id = ? AND day = ?').get(task.id, req.params.day)
			)
				return reply.code(204).send();
			// An extra's points are kept with the tick, so changing the task later doesn't change past totals.
			// A grown-up's tick earns none.
			const earns = !task.required && kidIds(db).has(req.params.memberId);
			db.prepare(
				'INSERT INTO task_done (task_id, member_id, day, points) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING',
			).run(req.params.id, req.params.memberId, req.params.day, earns ? task.points : 0);
			return reply.code(204).send();
		},
	);
	app.delete<{ Params: DoneParams }>(
		'/api/tasks/:id/done/:memberId/:day',
		{ schema: { params: doneParams } },
		async (req, reply) => {
			const { id, memberId, day } = req.params;
			const task = get(id);
			if (task?.household) {
				const no = refusal(task, req);
				if (no) {
					const { code, ...body } = no;
					return reply.code(code).send(body);
				}
				// Whoever ticked it.
				db.prepare('DELETE FROM task_done WHERE task_id = ? AND day = ?').run(id, day);
				return reply.code(204).send();
			}
			// Stars can't be taken back once they're in a jar: the bucket never goes below zero.
			const tick = db
				.prepare('SELECT points FROM task_done WHERE task_id = ? AND member_id = ? AND day = ?')
				.get(id, memberId, day) as { points: number } | undefined;
			if (tick && tick.points > bucket(db, memberId))
				return reply.code(409).send({ error: 'Those stars are already in a jar' });
			db.prepare('DELETE FROM task_done WHERE task_id = ? AND member_id = ? AND day = ?').run(id, memberId, day);
			return reply.code(204).send();
		},
	);
}
