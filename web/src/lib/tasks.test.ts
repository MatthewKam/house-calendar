import { describe, expect, it } from 'vitest';
import {
	HOUSEHOLD,
	cardTasks,
	didTask,
	doneDay,
	dueLabel,
	isOver,
	overdue,
	tasksFor,
	tasksInOrder,
	todayTasks,
	kindOf,
	reminderLabel,
	soonestFirst,
	dueOn,
	expired,
	goalsOf,
	requiredDone,
	starterTasks,
	taskProgress,
} from './tasks';
import type { Task, TaskDone } from './types';

// Tuesday 10 November 2026.
const TUE = new Date(2026, 10, 10);
const task = (p: Partial<Task>): Task => ({
	id: 't',
	title: 'Brush teeth',
	memberId: 'mia',
	days: [0, 1, 2, 3, 4, 5, 6],
	sortOrder: 0,
	createdAt: new Date(2026, 9, 1).toISOString(),
	time: null,
	category: 'non_negotiable',
	required: true,
	points: 0,
	icon: null,
	dueBy: null,
	once: !!p.dueBy,
	keep: false,
	household: false,
	alert: null,
	doneOn: {},
	...p,
});
const ticked = (taskId: string, memberId: string, day: string): TaskDone => ({ taskId, memberId, day }) as TaskDone;

describe("someone's card", () => {
	it("leaves the kids' shared goals off a grown-up's, and keeps the rest", () => {
		const all = [
			task({ id: 'bed', memberId: null }),
			task({ id: 'goal', memberId: null, required: false, category: 'bonus' }),
			task({ id: 'own', memberId: 'dad' }),
		];
		const ids = (id: string, stage: 'early' | 'adult' | null) => cardTasks(all, { id, stage }).map((t) => t.id);
		expect(ids('dad', 'adult')).toEqual(['bed', 'own']);
		expect(ids('pat', null)).toEqual(['bed']);
		expect(ids('mia', 'early')).toEqual(['bed', 'goal']);
	});
});

describe("grown-ups' and the household's tasks", () => {
	const today = '2026-11-10';
	const kept = (p: Partial<Task>) => task({ memberId: 'dad', once: true, keep: true, ...p });

	it("stay until they're done, crossed out that day, then over", () => {
		expect(dueOn(kept({}), TUE, 'dad')).toBe(true);
		expect(dueOn(kept({ dueBy: '2026-11-01' }), TUE, 'dad')).toBe(true);
		expect(dueOn(kept({ doneOn: { dad: today } }), TUE, 'dad')).toBe(true);
		const past = kept({ doneOn: { dad: '2026-11-09' } });
		expect(dueOn(past, TUE, 'dad')).toBe(false);
		expect([isOver(past, 'dad', today), isOver(kept({ dueBy: '2026-11-01' }), 'dad', today)]).toEqual([true, false]);
	});

	it('are overdue past their day, unless done, and those come first', () => {
		const late = kept({ id: 'late', dueBy: '2026-11-09' });
		expect(overdue(late, 'dad', today)).toBe(true);
		expect(overdue(kept({ dueBy: today }), 'dad', today)).toBe(false);
		expect(overdue(kept({ dueBy: '2026-11-09', doneOn: { dad: today } }), 'dad', today)).toBe(false);
		expect(tasksInOrder([kept({ id: 'a' }), late, kept({ id: 'b' })], 'dad', today).map((t) => t.id)).toEqual([
			'late',
			'a',
			'b',
		]);
	});

	it('are Daily, Reminders or Tasks; reminders soonest first, overdue from their time', () => {
		const soon = kept({ id: 'soon', dueBy: today, alert: '10:00' });
		const later = kept({ id: 'later', dueBy: today, alert: '18:30' });
		const friday = kept({ id: 'fri', dueBy: '2026-11-13', alert: '08:00' });
		expect([task({ alert: '19:00' }), soon, kept({ dueBy: today })].map(kindOf)).toEqual(['daily', 'reminder', 'task']);
		expect(soonestFirst([friday, later, soon]).map((t) => t.id)).toEqual(['soon', 'later', 'fri']);
		expect([soon, later, friday].map((t) => overdue(t, 'dad', today, '10:00'))).toEqual([true, false, false]);
		expect(overdue({ ...soon, doneOn: { dad: today } }, 'dad', today, '12:00')).toBe(false);
		expect(reminderLabel(today, '10:00', today)).toMatch(/10:00/);
		expect(reminderLabel('2026-11-13', '10:00', today)).toMatch(/^\D+ 10:00/);
		expect(reminderLabel('2026-12-12', '10:00', today)).toMatch(/12.*10:00/);
	});

	it('show on Today: daily due, reminders up to today, and tasks due by today with three of the rest', () => {
		const all = [
			task({ id: 'evening', memberId: 'dad', time: 'evening' }),
			task({ id: 'morning', memberId: 'dad', time: 'morning' }),
			task({ id: 'monday', memberId: 'dad', days: [1] }),
			kept({ id: 'r-tomorrow', dueBy: '2026-11-11', alert: '08:00' }),
			kept({ id: 'r-today', dueBy: today, alert: '18:00' }),
			kept({ id: 'r-late', dueBy: '2026-11-08', alert: '09:00' }),
			kept({ id: 'a' }),
			kept({ id: 'b', doneOn: { dad: today } }),
			kept({ id: 'c', dueBy: '2026-12-01' }),
			kept({ id: 'd' }),
			kept({ id: 'e', doneOn: { dad: today } }),
			kept({ id: 'due', dueBy: today }),
			kept({ id: 'late', dueBy: '2026-11-09' }),
			kept({ id: 'old', doneOn: { dad: '2026-11-09' } }),
		];
		const ids = (l: Task[]) => l.map((t) => t.id);
		const t = todayTasks(all, 'dad', today);
		expect(ids(t.daily)).toEqual(['morning', 'evening']);
		expect(ids(t.reminder)).toEqual(['r-late', 'r-today']);
		// Done today keeps its place (b), and isn't one of those left (e).
		expect(ids(t.task)).toEqual(['late', 'due', 'a', 'b', 'c']);
		expect(t.more).toBe(1);
		expect(todayTasks([], 'dad', today)).toEqual({ daily: [], reminder: [], task: [], more: 0 });
	});

	it('say when they are due', () => {
		expect(dueLabel(today, today)).toBe('Today');
		expect(dueLabel('2026-11-13', today)).toMatch(/^By \D+$/);
		expect(dueLabel('2026-12-12', today)).toMatch(/12/);
	});

	it("count only Daily ones in a grown-up's day, and only the household's on its card", () => {
		const all = [
			task({ id: 'bed', memberId: 'dad' }),
			kept({ id: 'gate' }),
			task({ id: 'bins', memberId: null, household: true }),
		];
		const p = taskProgress(all, [ticked('bins', 'mom', today)], today, [
			{ id: 'dad', stage: 'adult' },
			{ id: 'mia', stage: 'early' },
			{ id: HOUSEHOLD, stage: 'adult' },
		]);
		expect(p.get('dad')).toEqual({ due: 1, done: 0 });
		expect(p.has('mia')).toBe(false);
		expect(p.get(HOUSEHOLD)).toEqual({ due: 1, done: 1 });
		expect(tasksFor(all, 'dad').map((t) => t.id)).toEqual(['bed', 'gate']);
	});

	it("are done for the household by anyone's tick", () => {
		const bins = kept({ id: 'bins', memberId: null, household: true, doneOn: { mom: today } });
		expect(didTask([ticked('bins', 'mom', today)], bins, HOUSEHOLD, today)).toBe(true);
		expect(doneDay(bins, HOUSEHOLD)).toBe(today);
	});
});

describe("today's tasks", () => {
	it('is due on its weekdays, from the day it was added', () => {
		expect(dueOn(task({}), TUE, 'mia')).toBe(true);
		expect(dueOn(task({ days: [1, 3] }), TUE, 'mia')).toBe(false);
		// Added after that day: not missed.
		expect(dueOn(task({ createdAt: new Date(2026, 10, 11).toISOString() }), TUE, 'mia')).toBe(false);
	});

	it("keeps a one-time task until it's done or its day is past", () => {
		const once = task({ dueBy: '2026-11-12' });
		expect(dueOn(once, TUE, 'mia')).toBe(true);
		// Done yesterday: off the list today.
		expect(dueOn({ ...once, doneOn: { mia: '2026-11-09' } }, TUE, 'mia')).toBe(false);
		// Done today: still shows (ticked) today.
		expect(dueOn({ ...once, doneOn: { mia: '2026-11-10' } }, TUE, 'mia')).toBe(true);
		expect(dueOn(task({ dueBy: '2026-11-09' }), TUE, 'mia')).toBe(false);
		expect(expired(task({ dueBy: '2026-11-09' }), '2026-11-10')).toBe(true);
	});

	it("is all done when every required task due today is ticked (extras don't count)", () => {
		const tasks = [
			task({ id: 'a' }),
			task({ id: 'b', memberId: null }),
			task({ id: 'x', required: false, category: 'bonus', points: 2 }),
		];
		expect(requiredDone(tasks, [ticked('a', 'mia', '2026-11-10')], 'mia', '2026-11-10')).toBe(false);
		const both = [ticked('a', 'mia', '2026-11-10'), ticked('b', 'mia', '2026-11-10')];
		expect(requiredDone(tasks, both, 'mia', '2026-11-10')).toBe(true);
		// Everyone's task ticked by someone else doesn't count for Mia.
		expect(
			requiredDone(tasks, [ticked('a', 'mia', '2026-11-10'), ticked('b', 'sam', '2026-11-10')], 'mia', '2026-11-10'),
		).toBe(false);
		// Nothing due: not "all done".
		expect(requiredDone([], [], 'mia', '2026-11-10')).toBe(false);
	});

	it("fills each kid's bar with their own and everyone's required tasks", () => {
		const tasks = [task({ id: 'a' }), task({ id: 'b', memberId: null }), task({ id: 'c', memberId: 'sam' })];
		const progress = taskProgress(tasks, [ticked('a', 'mia', '2026-11-10')], '2026-11-10', [
			{ id: 'mia', stage: 'early' },
			{ id: 'sam', stage: 'early' },
			{ id: 'kai', stage: 'early' },
		]);
		expect(progress.get('mia')).toEqual({ due: 2, done: 1 });
		expect(progress.get('sam')).toEqual({ due: 2, done: 0 });
		// Kai's only task is everyone's.
		expect(progress.get('kai')).toEqual({ due: 1, done: 0 });
	});

	it("counts a kid's goals, their own and everyone's, not one-time ones that are over", () => {
		const goals = [
			task({ id: 'g1', required: false, category: 'bonus' }),
			task({ id: 'g2', required: false, category: 'bonus', memberId: null }),
			task({ id: 'g3', required: false, category: 'bonus', dueBy: '2026-11-01' }),
			task({ id: 'g4', required: false, category: 'bonus', memberId: 'sam' }),
		];
		expect(goalsOf(goals, 'mia', '2026-11-10').map((g) => g.id)).toEqual(['g1', 'g2']);
		expect(goalsOf(goals, 'mia', '2026-11-10', 'g1').map((g) => g.id)).toEqual(['g2']);
	});
});

describe('starter tasks', () => {
	it('offers tasks for a kid by age, and none for grown-ups', () => {
		expect(starterTasks('little').map((t) => t.title)).toContain('Tidy toys');
		expect(starterTasks('early').map((t) => t.title)).toContain('Get dressed');
		expect(starterTasks('tween')).toEqual(starterTasks('middle'));
		expect(starterTasks('adult')).toEqual([]);
		expect(starterTasks(null)).toEqual([]);
	});
});
