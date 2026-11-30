import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { openDb } from './db.ts';
import { bucket } from './rewards.ts';
import { household } from './testing.ts';

const days = [0, 1, 2, 3, 4, 5, 6];
const setup = () => {
	const h = household([
		{ id: 'sam', name: 'Sam', birthdate: '2021-03-01' },
		{ id: 'dad', name: 'Dad', birthdate: '1988-01-01' },
		{ id: 'mom', name: 'Mom' },
	]);
	const lists = async () => (await h.call('GET', '/api/task-lists')).body as string[];
	const add = async (p: object) => (await h.call('POST', '/api/tasks', { title: 'Bed', days, ...p })).body;
	const titles = async () => ((await h.call('GET', '/api/tasks')).body as { title: string }[]).map((t) => t.title);
	return { ...h, lists, add, titles };
};

describe('task lists', () => {
	it('are there because they were made, empty or not', async () => {
		const { call, lists } = setup();
		expect(await lists()).toEqual([]);
		expect((await call('PUT', '/api/task-lists/dad')).status).toBe(204);
		expect((await call('PUT', '/api/task-lists/dad')).status).toBe(204);
		expect((await call('PUT', '/api/task-lists/household')).status).toBe(204);
		expect((await call('PUT', '/api/task-lists/nobody')).status).toBe(404);
		expect(await lists()).toEqual(['dad', 'household']);
		expect((await call('DELETE', '/api/task-lists/mom')).status).toBe(404);
	});

	it('are made by a task, a goal, a moved task or a potty chart, but not by a task for everyone', async () => {
		const { call, lists, add } = setup();
		await add({ memberId: null });
		expect(await lists()).toEqual([]);
		const t = await add({ memberId: 'dad' });
		expect(await lists()).toEqual(['dad']);
		await call('PATCH', `/api/tasks/${t.id}`, { memberId: 'mom' });
		await add({ memberId: 'sam', category: 'bonus', points: 2 });
		await add({ memberId: null, household: true });
		expect((await lists()).sort()).toEqual(['dad', 'household', 'mom', 'sam']);
		// A change to a task for someone whose list is there makes nothing new.
		await call('DELETE', '/api/task-lists/sam');
		await call('PUT', '/api/potty/sam', { on: true });
		expect(await lists()).toContain('sam');
	});

	it('come with a new kid, once, and not a grown-up', async () => {
		const { call, lists } = setup();
		const kid = (await call('POST', '/api/members', { name: 'Leo', color: '#2fa66a' })).body.id;
		expect(await lists()).toEqual([]);
		await call('PATCH', `/api/members/${kid}`, { birthdate: '2024-01-01' });
		expect(await lists()).toEqual([kid]);
		await call('DELETE', `/api/task-lists/${kid}`);
		await call('PATCH', `/api/members/${kid}`, { name: 'Leonard' });
		expect(await lists()).toEqual([]);
		await call('PUT', `/api/task-lists/${kid}`);
		await call('DELETE', `/api/members/${kid}`);
		expect(await lists()).toEqual([]);
	});

	it("delete for good with their tasks and ticks; everyone's tasks and the kid's stars stay", async () => {
		const { call, db, lists, add, titles } = setup();
		const all = await add({ memberId: null, title: 'Teeth' });
		const goal = await add({ memberId: 'sam', title: 'Bike', category: 'bonus', points: 5 });
		await add({ memberId: 'dad', title: 'Gate' });
		await add({ memberId: null, household: true, title: 'Bins' });
		for (const t of [all, goal]) await call('PUT', `/api/tasks/${t.id}/done/sam/2026-11-04`);
		expect((await call('DELETE', '/api/task-lists/sam')).status).toBe(204);
		expect(await titles()).toEqual(['Teeth', 'Gate', 'Bins']);
		expect(await lists()).not.toContain('sam');
		expect(bucket(db, 'sam')).toBe(5);
		expect(db.prepare('SELECT task_id FROM task_done').all()).toEqual([{ task_id: all.id }]);
		await call('DELETE', '/api/task-lists/household');
		expect(await titles()).toEqual(['Teeth', 'Gate']);
	});

	it("are a parent's to make and delete, and a kid's device doesn't get the household's", async () => {
		const { app, db } = setup();
		db.prepare("INSERT INTO task_lists (owner) VALUES ('dad'), ('household')").run();
		const viewer = { role: 'wall' as string, parent: false, stillParent() {} };
		app.addHook('onRequest', async (req) => {
			req.raw.viewer = viewer as never;
		});
		const call = (method: 'GET' | 'PUT' | 'DELETE', url: string) => app.inject({ method, url });
		expect((await call('PUT', '/api/task-lists/mom')).statusCode).toBe(403);
		expect((await call('DELETE', '/api/task-lists/dad')).statusCode).toBe(403);
		expect((await call('GET', '/api/task-lists')).json()).toEqual(['dad', 'household']);
		viewer.role = 'kid';
		expect((await call('GET', '/api/task-lists')).json()).toEqual(['dad']);
	});

	it('start, for a family from before: every kid, and whoever has a task of their own', () => {
		const file = join(mkdtempSync(join(tmpdir(), 'cal-')), 'cal.db');
		openDb(file, 79).close();
		const old = new Database(file);
		old.exec(`INSERT INTO members (id, name, color, birthdate, stage) VALUES
        ('dad', 'Dad', '#000000', '1988-01-01', NULL), ('mom', 'Mom', '#000000', NULL, NULL),
        ('sam', 'Sam', '#000000', '2021-03-01', NULL), ('kim', 'Kim', '#000000', NULL, 'teen');
      INSERT INTO tasks (id, title, member_id, days) VALUES ('a', 'Gate', 'dad', '0123456'), ('b', 'Teeth', NULL, '0123456');`);
		const owners = (f: string) =>
			(openDb(f).prepare('SELECT owner FROM task_lists ORDER BY owner').all() as { owner: string }[]).map(
				(r) => r.owner,
			);
		old.close();
		expect(owners(file)).toEqual(['dad', 'kim', 'sam']);
	});
});
