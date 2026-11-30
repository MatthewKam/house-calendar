import { dayKey, fromDayKey, hhmm } from '../../lib/dates';
import { categoryLabel, dueLabel, overdue, reminderLabel, timeLabel } from '../../lib/tasks';
import type { Task } from '../../lib/types';
import { StarIcon } from '../ui/icons';
import { Tag } from '../ui/Chip';
import { useNow } from '../../lib/useNow';
import { feel } from '../../lib/haptics';
import s from './styles/Tasks.module.css';

/** A task's icon (if any) and title. */
export function TaskName({ task }: { task: Task }) {
	return (
		<>
			{task.icon && (
				<span className={s.taskIcon} aria-hidden="true">
					{task.icon}
				</span>
			)}
			{task.title}
		</>
	);
}

/**
 * Its tags: Everyone (a shared task), its category, when it's due, and the stars an extra is worth. On a grown-up's
 * card (`grownUp`), just whether it's everyone's and when it's due.
 */
export function TaskTags({ task, grownUp }: { task: Task; grownUp?: string }) {
	const now = useNow();
	const today = dayKey(now);
	const late = !!grownUp && overdue(task, grownUp, today, hhmm(now.toISOString()));
	const bell = task.alert && (
		<Tag className={s.tag}>
			<span aria-label={`Alert at ${timeLabel(task.alert)}`}>🔔 {timeLabel(task.alert)}</span>
		</Tag>
	);
	if (grownUp)
		return (
			<>
				{!task.memberId && !task.household && <Tag className={s.tag}>Everyone</Tag>}
				{late && (
					<Tag className={s.tag} tone="danger">
						Overdue
					</Tag>
				)}
				{!task.once && bell}
				{(!late || task.alert) && task.dueBy && (
					<Tag className={s.tag} tone="soon">
						{task.alert ? reminderLabel(task.dueBy, task.alert, today) : dueLabel(task.dueBy, today)}
					</Tag>
				)}
			</>
		);
	return (
		<>
			{/* Editing or deleting a shared task changes it for the whole family. */}
			{!task.memberId && <Tag className={s.tag}>{task.required ? 'Everyone' : 'All kids'}</Tag>}
			<Tag className={s.tag} tone={task.required ? 'plain' : 'good'}>
				{categoryLabel(task.category)}
			</Tag>
			{bell}
			{/* One-time: when it's gone from the list. */}
			{task.dueBy && (
				<Tag className={s.tag} tone="soon">
					{task.dueBy === today
						? 'Today only'
						: `By ${fromDayKey(task.dueBy).toLocaleDateString([], { weekday: 'short' })}`}
				</Tag>
			)}
			{/* Stars, for an extra worth any (a chore can be worth none). */}
			{!task.required && task.points > 0 && (
				<Tag className={s.tag} tone="warn">
					<span className={s.starTag} aria-label={`${task.points} stars`}>
						{task.points}
						<StarIcon className={s.star} />
					</span>
				</Tag>
			)}
		</>
	);
}

/** A task to tick off (today's list, or a day picked in History). */
export function TaskTick({
	task,
	ticked,
	onToggle,
	grownUp,
	by,
}: {
	task: Task;
	ticked: boolean;
	onToggle: () => void;
	/** On a grown-up's card (their id, or HOUSEHOLD): crossed out once done, with fewer tags. */
	grownUp?: string;
	/** Who did it, for the household's. */
	by?: string;
}) {
	return (
		<button
			className={`${s.task} ${ticked ? s.ticked : ''} ${grownUp ? s.grown : ''} ${task.required ? '' : s.extra}`}
			aria-pressed={ticked}
			onClick={() => {
				feel(ticked ? 'select' : 'done');
				onToggle();
			}}
		>
			<span className={s.box} aria-hidden="true">
				{ticked ? '✓' : ''}
			</span>
			<span className={s.taskTitle}>
				<TaskName task={task} />
			</span>
			{ticked && by && <span className={s.by}>✓ {by}</span>}
			<TaskTags task={task} grownUp={grownUp} />
		</button>
	);
}
