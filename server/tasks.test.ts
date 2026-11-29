import { beforeEach, describe, expect, it } from 'vitest';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';

let app: ReturnType<typeof buildApp>;
let riley: string;
const json = <T = any>(res: { body: string }) => JSON.parse(res.body) as T;

beforeEach(async () => {
	app = buildApp(openDb(':memory:'));
	riley = json(
		await app.inject({ method: 'POST', url: '/api/members', payload: { name: 'Riley', color: '#2fa66a' } }),
	).id;
	// A kid: grown-ups earn no stars.
	await app.inject({ method: 'PATCH', url: `/api/members/${riley}`, payload: { stage: 'early' } });
});

describe('tasks', () => {
	it('adds, edits and removes a task', async () => {
		const created = await app.inject({
			method: 'POST',
			url: '/api/tasks',
			payload: { title: ' Feed the dog ', memberId: riley, days: [6, 0, 3, 3] },
		});
		expect(created.statusCode).toBe(201);
		const task = json(created);
		// What it didn't say is filled in (shared/tasks.ts): a Daily task, any time, no points or icon.
		expect(task).toMatchObject({
			title: 'Feed the dog',
			memberId: riley,
			days: [0, 3, 6],
			time: null,
			category: 'non_negotiable',
			required: true,
			points: 0,
			icon: null,
			dueBy: null,
		});
		expect(Date.parse(task.createdAt)).not.toBeNaN();

		const edited = json(await app.inject({ method: 'PATCH', url: `/api/tasks/${task.id}`, payload: { days: [1, 4] } }));
		// An edit changes only what it sends; nothing's filled in.
		expect(edited).toMatchObject({ days: [1, 4], title: 'Feed the dog', category: 'non_negotiable' });
		const evening = { method: 'PATCH', url: `/api/tasks/${task.id}`, payload: { time: 'evening' } } as const;
		expect(json(await app.inject(evening))).toMatchObject({ time: 'evening', days: [1, 4] });
		expect((await app.inject({ method: 'PATCH', url: `/api/tasks/${task.id}`, payload: {} })).statusCode).toBe(400);
		expect(
			(await app.inject({ method: 'PATCH', url: `/api/tasks/${task.id}`, payload: { time: 'noon' } })).statusCode,
		).toBe(400);
		expect((await app.inject({ method: 'DELETE', url: `/api/tasks/${task.id}` })).statusCode).toBe(204);
		expect(json(await app.inject({ url: '/api/tasks' }))).toEqual([]);
	});

	it('rejects unknown kids and empty schedules', async () => {
		expect(
			(await app.inject({ method: 'POST', url: '/api/tasks', payload: { title: 'X', memberId: 'nope', days: [1] } }))
				.statusCode,
		).toBe(400);
		expect(
			(await app.inject({ method: 'POST', url: '/api/tasks', payload: { title: 'X', memberId: riley, days: [] } }))
				.statusCode,
		).toBe(400);
	});

	it('checks a task off for a day and back again', async () => {
		const { id } = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Make bed', memberId: riley, days: [0, 1, 2, 3, 4, 5, 6] },
			}),
		);
		const week = '/api/tasks/done?from=2026-10-04&to=2026-10-11';
		await app.inject({ method: 'PUT', url: `/api/tasks/${id}/done/${riley}/2026-10-06` });
		await app.inject({ method: 'PUT', url: `/api/tasks/${id}/done/${riley}/2026-10-06` }); // repeat is harmless
		await app.inject({ method: 'PUT', url: `/api/tasks/${id}/done/${riley}/2026-10-11` }); // next week
		expect(json(await app.inject({ url: week }))).toEqual([
			{ taskId: id, memberId: riley, day: '2026-10-06', points: 0 },
		]);
		await app.inject({ method: 'DELETE', url: `/api/tasks/${id}/done/${riley}/2026-10-06` });
		expect(json(await app.inject({ url: week }))).toEqual([]);
	});

	it("removes a kid's tasks and history with them", async () => {
		const { id } = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Make bed', memberId: riley, days: [1] },
			}),
		);
		await app.inject({ method: 'PUT', url: `/api/tasks/${id}/done/${riley}/2026-10-05` });
		await app.inject({ method: 'DELETE', url: `/api/members/${riley}` });
		expect(json(await app.inject({ url: '/api/tasks' }))).toEqual([]);
		expect(json(await app.inject({ url: '/api/tasks/done?from=2026-10-01&to=2026-11-01' }))).toEqual([]);
	});

	it('lets everyone do a shared task, each ticking off their own', async () => {
		const sam = json(
			await app.inject({ method: 'POST', url: '/api/members', payload: { name: 'Sam', color: '#2f7de1' } }),
		).id;
		const shared = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Brush teeth', memberId: null, days: [2] },
			}),
		);
		expect(shared.memberId).toBeNull();
		await app.inject({ method: 'PUT', url: `/api/tasks/${shared.id}/done/${riley}/2026-10-06` });
		expect(json(await app.inject({ url: '/api/tasks/done?from=2026-10-04&to=2026-10-11' }))).toEqual([
			{ taskId: shared.id, memberId: riley, day: '2026-10-06', points: 0 },
		]);

		// Someone else's own task can't be ticked off for them.
		const mine = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Make bed', memberId: riley, days: [2] },
			}),
		);
		expect((await app.inject({ method: 'PUT', url: `/api/tasks/${mine.id}/done/${sam}/2026-10-06` })).statusCode).toBe(
			400,
		);

		// Giving the shared task to Sam only drops Riley's ticks for it.
		await app.inject({ method: 'PUT', url: `/api/tasks/${shared.id}/done/${sam}/2026-10-06` });
		await app.inject({ method: 'PATCH', url: `/api/tasks/${shared.id}`, payload: { memberId: sam } });
		expect(json(await app.inject({ url: '/api/tasks/done?from=2026-10-04&to=2026-10-11' }))).toEqual([
			{ taskId: shared.id, memberId: sam, day: '2026-10-06', points: 0 },
		]);
	});

	it('stores time and category: tasks are required, goals ("bonus") are worth points', async () => {
		const add = async (body: object) =>
			json(
				await app.inject({
					method: 'POST',
					url: '/api/tasks',
					payload: { title: 'X', memberId: riley, days: [2], ...body },
				}),
			);
		// Daily is the default, and "everyday" is no longer accepted.
		expect(await add({})).toMatchObject({ time: null, category: 'non_negotiable', required: true, points: 0 });
		const old = await app.inject({
			method: 'POST',
			url: '/api/tasks',
			payload: { title: 'X', memberId: riley, days: [2], category: 'everyday' },
		});
		expect(old.statusCode).toBe(400);
		// Daily ("non_negotiable") is always required, so its points are dropped.
		expect(await add({ category: 'non_negotiable', required: false, points: 5, time: 'morning' })).toMatchObject({
			category: 'non_negotiable',
			required: true,
			points: 0,
			time: 'morning',
		});
		// A goal ("bonus") is never required.
		expect(await add({ category: 'bonus', required: true, points: 3 })).toMatchObject({ required: false, points: 3 });
		// Chores are tasks, so they're required too.
		expect(await add({ category: 'chores', required: false, points: 2, time: 'evening' })).toMatchObject({
			required: true,
			points: 0,
			time: 'evening',
		});
		const bad = await app.inject({
			method: 'POST',
			url: '/api/tasks',
			payload: { title: 'X', memberId: riley, days: [2], time: 'noon' },
		});
		expect(bad.statusCode).toBe(400);
	});

	it('adds up stars from extras into the bucket, as they were when ticked', async () => {
		const extra = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Wash car', memberId: riley, days: [0, 1, 2, 3, 4, 5, 6], category: 'bonus', points: 5 },
			}),
		);
		const req = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Make bed', memberId: riley, days: [0, 1, 2, 3, 4, 5, 6] },
			}),
		);
		for (const day of ['2026-09-30', '2026-10-02', '2026-10-05']) {
			await app.inject({ method: 'PUT', url: `/api/tasks/${extra.id}/done/${riley}/${day}` });
			await app.inject({ method: 'PUT', url: `/api/tasks/${req.id}/done/${riley}/${day}` }); // required: no points
		}
		// Raising the value later doesn't change what was already earned.
		await app.inject({ method: 'PATCH', url: `/api/tasks/${extra.id}`, payload: { points: 50 } });
		await app.inject({ method: 'PUT', url: `/api/tasks/${extra.id}/done/${riley}/2026-10-06` });

		// 5 + 5 + 5 + 50: every star ever earned (none are in jars yet).
		expect(json(await app.inject({ url: '/api/rewards/buckets' }))).toEqual([{ memberId: riley, stars: 65 }]);
	});

	it('keeps a one-time task with its due-by day, and when each person did it', async () => {
		const once = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Return library book', memberId: riley, days: [2], dueBy: '2026-10-09' },
			}),
		);
		// On the list every day until it's done, so its weekdays are all of them.
		expect(once).toMatchObject({ dueBy: '2026-10-09', days: [0, 1, 2, 3, 4, 5, 6], doneOn: {} });
		await app.inject({ method: 'PUT', url: `/api/tasks/${once.id}/done/${riley}/2026-10-08` });
		const listed = json<any[]>(await app.inject({ url: '/api/tasks' })).find((t) => t.id === once.id);
		expect(listed.doneOn).toEqual({ [riley]: '2026-10-08' });
		// Made a repeating task again: no due-by day, and its weekdays back.
		const back = json(
			await app.inject({ method: 'PATCH', url: `/api/tasks/${once.id}`, payload: { dueBy: null, days: [1, 3] } }),
		);
		expect(back).toMatchObject({ dueBy: null, days: [1, 3] });
		expect(
			(
				await app.inject({
					method: 'POST',
					url: '/api/tasks',
					payload: { title: 'X', memberId: riley, days: [2], dueBy: 'Friday' },
				})
			).statusCode,
		).toBe(400);
	});

	it('reorders tasks, keeping the rest after the ones given', async () => {
		const add = async (title: string) =>
			json(await app.inject({ method: 'POST', url: '/api/tasks', payload: { title, memberId: riley, days: [2] } }))
				.id as string;
		const a = await add('A');
		const b = await add('B');
		const c = await add('C');
		const res = json(await app.inject({ method: 'PUT', url: '/api/tasks/order', payload: { ids: [c, a] } }));
		expect(res.map((t: any) => t.title)).toEqual(['C', 'A', 'B']);
		expect(json(await app.inject({ url: '/api/tasks' })).map((t: any) => t.id)).toEqual([c, a, b]);
	});

	it('includes the stars each tick earned', async () => {
		const { id } = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Wash car', memberId: riley, days: [2], category: 'bonus', points: 4 },
			}),
		);
		await app.inject({ method: 'PUT', url: `/api/tasks/${id}/done/${riley}/2026-10-06` });
		expect(json(await app.inject({ url: '/api/tasks/done?from=2026-10-04&to=2026-10-11' }))).toEqual([
			{ taskId: id, memberId: riley, day: '2026-10-06', points: 4 },
		]);
	});

	describe("grown-ups' and the household's", () => {
		const call = async (method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object) => {
			const res = await app.inject({ method, url, payload });
			return { status: res.statusCode, body: res.body ? json(res) : undefined };
		};
		const days = [0, 1, 2, 3, 4, 5, 6];
		const add = (p: object) => call('POST', '/api/tasks', { title: 'Fix the gate', days, ...p });
		const list = async () => json<any[]>(await app.inject({ url: '/api/tasks' }));
		const ticks = async () => json<any[]>(await app.inject({ url: '/api/tasks/done?from=2026-10-01&to=2026-11-01' }));
		let dad: string;
		let mom: string;
		beforeEach(async () => {
			const member = async (name: string) =>
				(await call('POST', '/api/members', { name, color: '#2f7de1' })).body.id as string;
			dad = await member('Dad');
			mom = await member('Mom');
			await call('PATCH', `/api/members/${dad}`, { stage: 'adult' });
		});

		it("a grown-up's one-time task needs no due day and stays; a kid's and everyone's need one", async () => {
			const t = (await add({ memberId: dad, once: true, days: [1] })).body;
			expect(t).toMatchObject({ once: true, keep: true, dueBy: null, days, household: false });
			expect((await add({ memberId: mom, dueBy: '2026-10-09' })).body).toMatchObject({ once: true, keep: true });
			for (const memberId of [riley, null]) {
				expect((await add({ memberId, once: true })).status).toBe(400);
				expect((await add({ memberId, dueBy: '2026-10-09' })).body).toMatchObject({ once: true, keep: false });
			}
			// Given to a kid: a due day first.
			expect((await call('PATCH', `/api/tasks/${t.id}`, { memberId: riley })).status).toBe(400);
			const moved = await call('PATCH', `/api/tasks/${t.id}`, { memberId: riley, dueBy: '2026-10-09' });
			expect(moved.body).toMatchObject({ once: true, keep: false });
			// Made daily: no due day.
			expect((await call('PATCH', `/api/tasks/${t.id}`, { once: false, days: [1] })).body).toMatchObject({
				once: false,
				dueBy: null,
				days: [1],
			});
		});

		it("an older app's edit (no `once`) leaves an undated task one-time, and can still make one repeat", async () => {
			const t = (await add({ memberId: dad, once: true })).body;
			const old = { title: 'Gate', memberId: dad, days, dueBy: null };
			expect((await call('PATCH', `/api/tasks/${t.id}`, old)).body).toMatchObject({ once: true, keep: true });
			const dated = (await add({ memberId: dad, dueBy: '2026-10-09' })).body;
			expect((await call('PATCH', `/api/tasks/${dated.id}`, old)).body).toMatchObject({ once: false, keep: false });
			const house = (await add({ memberId: null, household: true })).body;
			expect((await call('PATCH', `/api/tasks/${house.id}`, { ...old, memberId: null })).body.household).toBe(true);
		});

		it('one tick finishes a household task for everyone, and any grown-up can take it back', async () => {
			const t = (await add({ memberId: null, household: true, once: true })).body;
			expect(t).toMatchObject({ household: true, keep: true });
			const tick = (who: string) => `/api/tasks/${t.id}/done/${who}/2026-10-06`;
			expect((await call('PUT', tick(riley))).status).toBe(400);
			expect((await call('PUT', tick(dad))).status).toBe(204);
			expect((await call('PUT', tick(mom))).status).toBe(204);
			expect(await ticks()).toEqual([{ taskId: t.id, memberId: dad, day: '2026-10-06', points: 0 }]);
			expect((await list())[0].doneOn).toEqual({ [dad]: '2026-10-06' });
			expect((await call('DELETE', tick(mom))).status).toBe(204);
			expect(await ticks()).toEqual([]);
		});

		it("isn't a goal or one person's; given to someone it's theirs", async () => {
			expect((await add({ memberId: null, household: true, category: 'bonus' })).status).toBe(400);
			expect((await add({ memberId: dad, household: true })).status).toBe(400);
			const t = (await add({ memberId: null, household: true })).body;
			expect((await call('PATCH', `/api/tasks/${t.id}`, { category: 'bonus' })).status).toBe(400);
			expect((await call('PATCH', `/api/tasks/${t.id}`, { memberId: dad })).body.household).toBe(false);
		});

		it('goes with the person who finished it, rather than coming back; the others stay', async () => {
			const done = (await add({ memberId: null, household: true, once: true })).body;
			const daily = (await add({ memberId: null, household: true })).body;
			for (const t of [done, daily]) await call('PUT', `/api/tasks/${t.id}/done/${mom}/2026-10-06`);
			await call('DELETE', `/api/members/${mom}`);
			expect((await list()).map((t) => t.id)).toEqual([daily.id]);
		});

		it("is kept from kids' devices, and needs a parent to tick on a locked one", async () => {
			const db = openDb(':memory:');
			const add = db.prepare('INSERT INTO members (id, name, color, stage) VALUES (?, ?, ?, ?)');
			add.run('dad', 'Dad', '#000000', 'adult');
			db.prepare("INSERT INTO tasks (id, title, days, household) VALUES ('rent', 'Rent', '0123456', 1)").run();
			const viewer = { role: 'wall' as string, parent: false, stillParent() {} };
			const guarded = buildApp(db);
			guarded.addHook('onRequest', async (req) => {
				req.raw.viewer = viewer as any;
			});
			const tick = (method: 'PUT' | 'DELETE') =>
				guarded.inject({ method, url: '/api/tasks/rent/done/dad/2026-10-06' }).then((r) => r.statusCode);
			const seen = async () => json<any[]>(await guarded.inject({ url: '/api/tasks' })).length;
			expect(await tick('PUT')).toBe(403);
			expect(await seen()).toBe(1);
			viewer.parent = true;
			expect(await tick('PUT')).toBe(204);
			viewer.parent = false;
			expect(await tick('DELETE')).toBe(403);
			viewer.role = 'kid';
			expect(await seen()).toBe(0);
		});
	});

	it('stores an optional icon for a task', async () => {
		const t = json(
			await app.inject({
				method: 'POST',
				url: '/api/tasks',
				payload: { title: 'Brush teeth', memberId: riley, days: [2], icon: '🦷' },
			}),
		);
		expect(t.icon).toBe('🦷');
		const changed = json(await app.inject({ method: 'PATCH', url: `/api/tasks/${t.id}`, payload: { icon: '' } }));
		expect(changed.icon).toBeNull();
		const plain = json(
			await app.inject({ method: 'POST', url: '/api/tasks', payload: { title: 'X', memberId: riley, days: [2] } }),
		);
		expect(plain.icon).toBeNull();
	});
});
