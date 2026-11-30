import { addDays, dayKey, fromDayKey } from './dates';
import { isKid } from './people';
import type { Member, Stage, Task, TaskCategory, TaskDone, TaskTime } from './types';

const CATEGORIES: { id: TaskCategory; label: string; hint: string }[] = [
	{ id: 'non_negotiable', label: 'Daily', hint: "Must be done every day it's due; always counts toward the bar." },
	{ id: 'chores', label: 'Chores', hint: 'Jobs around the house.' },
	// A goal: optional, ticked any day it's done for its stars. Listed in its own Goals section.
	{ id: 'bonus', label: 'Goal', hint: 'Ticked any day they do it, for its stars; never required.' },
];
export const categoryLabel = (c: TaskCategory) => CATEGORIES.find((x) => x.id === c)?.label ?? c;
/** The kinds of task, without goals. */
export const TASK_CATEGORIES = CATEGORIES.filter((c) => c.id !== 'bonus');

/** Goals on a kid's list at once, counting ones for everyone (server/tasks.ts). */
export const MAX_GOALS = 5;
/** A kid's goals (null: everyone's), not counting `except` or one-time goals that are over. */
export const goalsOf = (tasks: Task[], memberId: string | null, today: string, except?: string) =>
	tasks.filter(
		(t) =>
			!t.required &&
			t.id !== except &&
			(memberId === null || t.memberId === memberId || t.memberId === null) &&
			(!t.dueBy || t.dueBy >= today),
	);

/** Parts of the day, in the order the Tasks page lists them. */
export const TIMES: { id: TaskTime | null; label: string }[] = [
	{ id: 'morning', label: 'Morning' },
	{ id: null, label: 'Anytime' },
	{ id: 'evening', label: 'Evening' },
];

/** How a kid is doing on one day's tasks. */
export interface Progress {
	due: number;
	done: number;
}

/** Whose card the household's tasks are on, where a member's id would be. */
export const HOUSEHOLD = 'household';

/** A person's tasks: their own, plus the ones for everyone. HOUSEHOLD: the household's, which are no one else's. */
export const tasksFor = (tasks: Task[], memberId: string) =>
	tasks.filter((c) =>
		memberId === HOUSEHOLD ? c.household : !c.household && (c.memberId === memberId || c.memberId === null),
	);

/** The tasks on someone's card: without the kids' shared goals for a grown-up, who earns no stars. */
export const cardTasks = (tasks: Task[], m: Pick<Member, 'id' | 'stage'>) =>
	tasksFor(tasks, m.id).filter((t) => t.required || t.memberId !== null || isKid(m));

/**
 * Due on this day for this person: on its weekdays, from the day it was added (earlier days aren't
 * missed, it didn't exist yet). A one-time task is due every day until they do it (it shows ticked
 * that day) or its due-by day ends.
 */
export function dueOn(c: Task, d: Date, memberId: string) {
	const day = dayKey(d);
	if (day < dayKey(new Date(c.createdAt))) return false;
	if (!c.once) return c.days.includes(d.getDay());
	const doneOn = doneDay(c, memberId);
	return (c.keep || (!!c.dueBy && day <= c.dueBy)) && (!doneOn || day <= doneOn);
}

/** The day a one-time task was done: by this person, or (the household's) by anyone. */
export const doneDay = (c: Task, memberId: string): string | undefined =>
	c.household ? Object.values(c.doneOn).sort()[0] : c.doneOn[memberId];

/** A grown-up's one-time task that's past its due day (a reminder: its time) and still to do. `now`: HH:MM. */
export const overdue = (c: Task, memberId: string, today: string, now = '00:00') =>
	c.keep &&
	!!c.dueBy &&
	(c.dueBy < today || (c.dueBy === today && !!c.alert && c.alert <= now)) &&
	!doneDay(c, memberId);

/** A grown-up's sections: Daily ones repeat; a Reminder is a one-time one with a time; the rest are Tasks. */
export type TaskKind = 'daily' | 'reminder' | 'task';
export const kindOf = (c: Pick<Task, 'once' | 'alert'>): TaskKind =>
	!c.once ? 'daily' : c.alert ? 'reminder' : 'task';

/** A Reminders section: soonest first (so overdue ones lead). */
export const soonestFirst = (tasks: Task[]) =>
	[...tasks].sort((a, b) => `${a.dueBy} ${a.alert}`.localeCompare(`${b.dueBy} ${b.alert}`));

const partOfDay = (c: Task) => TIMES.findIndex((t) => t.id === c.time);
/** A grown-up's (or the household's) tasks on their list today, by section, in order. */
export function sectionTasks(tasks: Task[], owner: string, today: string): Record<TaskKind, Task[]> {
	const due = tasks.filter((c) => dueOn(c, fromDayKey(today), owner));
	const of = (kind: TaskKind) => due.filter((c) => kindOf(c) === kind);
	return {
		daily: of('daily').sort((a, b) => partOfDay(a) - partOfDay(b)),
		reminder: soonestFirst(of('reminder')),
		task: tasksInOrder(of('task'), owner, today),
	};
}

/** Tasks with no day that Today shows, at most. */
export const TODAY_TASKS = 3;
/**
 * What Today shows of a list: Daily ones due today, Reminders up to today, and Tasks due by today with the first few
 * of the rest; `more`: how many still to do are left for the Tasks page. Ones done today keep their place.
 */
export function todayTasks(tasks: Task[], owner: string, today: string) {
	const { daily, reminder, task } = sectionTasks(tasks, owner, today);
	const now = (t: Task) => !!t.dueBy && t.dueBy <= today;
	const rest = task.filter((t) => !now(t));
	return {
		daily,
		reminder: reminder.filter(now),
		task: [...task.filter(now), ...rest.slice(0, TODAY_TASKS)],
		more: rest.slice(TODAY_TASKS).filter((t) => !doneDay(t, owner)).length,
	};
}

/** HH:MM as the device says times ("7:00 PM"). */
export function timeLabel(hhmm: string) {
	const [h, m] = hhmm.split(':').map(Number);
	return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

/** When a reminder goes off: "10:00 AM" today, "Fri 10:00 AM" this week, "Dec 12, 10:00 AM" otherwise. */
export function reminderLabel(dueBy: string, alert: string, today: string) {
	if (dueBy === today) return timeLabel(alert);
	const near = dueBy > today && dueBy <= dayKey(addDays(fromDayKey(today), 6));
	const day = fromDayKey(dueBy).toLocaleDateString(
		[],
		near ? { weekday: 'short' } : { month: 'short', day: 'numeric' },
	);
	return `${day}${near ? ' ' : ', '}${timeLabel(alert)}`;
}

/** A one-time task that's over for this person: past its due day, or (one that stays) done before today. */
export function isOver(c: Task, memberId: string, today: string) {
	if (!c.keep) return expired(c, today);
	const day = doneDay(c, memberId);
	return !!day && day < today;
}

/** A grown-up's (or the household's) Tasks section: overdue ones first, the rest in their order. */
export const tasksInOrder = (tasks: Task[], memberId: string, today: string) => [
	...tasks.filter((t) => overdue(t, memberId, today)),
	...tasks.filter((t) => !overdue(t, memberId, today)),
];

/** When a one-time task is due, in a word or two: "Today", "By Fri", or "By Dec 12" when it's over a week off. */
export function dueLabel(dueBy: string, today: string) {
	if (dueBy === today) return 'Today';
	const d = fromDayKey(dueBy);
	const near = dueBy > today && dueBy <= dayKey(addDays(fromDayKey(today), 6));
	return `By ${d.toLocaleDateString([], near ? { weekday: 'short' } : { month: 'short', day: 'numeric' })}`;
}

/** A one-time task whose due-by day has passed: off the lists (its ticks stay in the history). */
export const expired = (c: Task, today: string) => !!c.dueBy && c.dueBy < today;

/** Did this person (the household's: anyone) do this task on this day? */
export const didTask = (done: TaskDone[], c: Task, memberId: string, day: string) =>
	done.some((d) => d.taskId === c.id && (c.household || d.memberId === memberId) && d.day === day);

/** Whether this person has ticked every required task due on `day` (extras don't count); false if none are due. */
export function requiredDone(tasks: Task[], done: TaskDone[], memberId: string, day: string) {
	const due = tasksFor(tasks, memberId).filter((c) => c.required && dueOn(c, fromDayKey(day), memberId));
	return due.length > 0 && due.every((c) => didTask(done, c, memberId, day));
}

/**
 * Per member: required tasks due on `day` (their own and everyone's) and how many they've ticked off.
 * Extras don't count here; they earn points instead. For a grown-up (or the household) only Daily tasks count, so
 * a long list of one-time ones never makes the day look unfinished.
 */
export function taskProgress(
	tasks: Task[],
	done: TaskDone[],
	day: string,
	people: Pick<Member, 'id' | 'stage'>[],
): Map<string, Progress> {
	const out = new Map<string, Progress>();
	for (const { id, stage } of people) {
		const kid = isKid({ stage });
		const due = tasksFor(tasks, id).filter((c) => c.required && (kid || !c.once) && dueOn(c, fromDayKey(day), id));
		if (due.length) out.set(id, { due: due.length, done: due.filter((c) => didTask(done, c, id, day)).length });
	}
	return out;
}

/** 0-100, for filling a name button. */
export const percent = (p?: Progress) => (p && p.due ? Math.round((p.done / p.due) * 100) : 0);

/** Icons to pick from for a task, roughly grouped: routines, chores, school, activities, pets, rewards. */
export const TASK_ICONS = [
	'🦷',
	'🛏️',
	'🚿',
	'🛁',
	'👕',
	'🧦',
	'👟',
	'🧴',
	'💊',
	'😴',
	'🍽️',
	'🧽',
	'🧺',
	'🗑️',
	'🧹',
	'🪴',
	'🧸',
	'🚗',
	'🛒',
	'📦',
	'📚',
	'✏️',
	'🎒',
	'🎹',
	'🎻',
	'🎨',
	'🧮',
	'💻',
	'📖',
	'🗣️',
	'⚽',
	'🏀',
	'🏊',
	'🚴',
	'🤸',
	'🥋',
	'🐶',
	'🐱',
	'🐟',
	'⭐',
];

/** A task offered while setting up, for a kid of one age (Setup's "Starter tasks"). */
export interface StarterTask {
	title: string;
	icon: string;
	category: 'non_negotiable' | 'chores';
	time: 'morning' | 'evening' | null;
}
const STARTERS: Record<'little' | 'early' | 'older', StarterTask[]> = {
	// 2–3: a few small things with a grown-up's help.
	little: [
		{ title: 'Brush teeth', icon: '🦷', category: 'non_negotiable', time: 'morning' },
		{ title: 'Brush teeth', icon: '🦷', category: 'non_negotiable', time: 'evening' },
		{ title: 'Wash hands', icon: '🧼', category: 'non_negotiable', time: null },
		{ title: 'Tidy toys', icon: '🧸', category: 'chores', time: 'evening' },
	],
	// 4–6: their own morning and evening, and a first chore.
	early: [
		{ title: 'Get dressed', icon: '👕', category: 'non_negotiable', time: 'morning' },
		{ title: 'Brush teeth', icon: '🦷', category: 'non_negotiable', time: 'morning' },
		{ title: 'Brush teeth', icon: '🦷', category: 'non_negotiable', time: 'evening' },
		{ title: 'Make bed', icon: '🛏️', category: 'chores', time: 'morning' },
		{ title: 'Tidy toys', icon: '🧸', category: 'chores', time: 'evening' },
		{ title: 'Set the table', icon: '🍽️', category: 'chores', time: 'evening' },
	],
	// 7 and up.
	older: [
		{ title: 'Make bed', icon: '🛏️', category: 'chores', time: 'morning' },
		{ title: 'Brush teeth', icon: '🦷', category: 'non_negotiable', time: 'evening' },
		{ title: 'Homework', icon: '📚', category: 'non_negotiable', time: null },
		{ title: 'Tidy room', icon: '🧸', category: 'chores', time: null },
		{ title: 'Clear dishes', icon: '🧽', category: 'chores', time: 'evening' },
	],
};
/** The starter tasks for a kid's stage (none for a grown-up, or someone with no stage). */
export function starterTasks(stage: Stage | null): StarterTask[] {
	if (!stage || stage === 'adult') return [];
	return STARTERS[stage === 'little' || stage === 'early' ? stage : 'older'];
}

/** Quick titles in the task sheet, each with a matching icon. */
export const QUICK_TASKS: { title: string; icon: string }[] = [
	{ title: 'Make bed', icon: '🛏️' },
	{ title: 'Brush teeth', icon: '🦷' },
	{ title: 'Get dressed', icon: '👕' },
	{ title: 'Feed the pet', icon: '🐶' },
	{ title: 'Set the table', icon: '🍽️' },
	{ title: 'Clear dishes', icon: '🧽' },
	{ title: 'Tidy room', icon: '🧸' },
	{ title: 'Homework', icon: '📚' },
];
