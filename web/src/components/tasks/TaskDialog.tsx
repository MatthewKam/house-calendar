import { useState, type FormEvent } from 'react';
import { addDays, dayKey, fromDayKey, hhmm, startOfWeek } from '../../lib/dates';
import { UNASSIGNED } from '../../lib/color';
import {
	goalsOf,
	HOUSEHOLD,
	kindOf,
	MAX_GOALS,
	type TaskKind,
	QUICK_TASKS,
	TASK_CATEGORIES,
	TASK_ICONS,
	TIMES,
} from '../../lib/tasks';
import { MOMENT_KINDS } from '../../lib/moments';
import { useGoalActions, useGoalLibrary, useTasks } from '../../lib/queries';
import type { Task, TaskCategory, TaskInput, TaskTime, Member, MomentKind } from '../../lib/types';
import ConfirmDialog from '../ui/ConfirmDialog';
import GoalPicker from './GoalPicker';
import PointsStepper from './PointsStepper';
import g from './styles/Goals.module.css';
import IconPicker from '../ui/IconPicker';
import { PickChip } from '../ui/NameChip';
import sheet from '../ui/styles/Sheet.module.css';
import c from './styles/Tasks.module.css';
import DateInput, { TimeInput } from '../ui/DateInput';
import Switch from '../ui/Switch';
import { usePush } from '../../lib/usePush';
import Sheet from '../ui/Sheet';
import { Button, IconButton } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { Field, Fieldset, Input } from '../ui/Field';
import { Segmented } from '../ui/Segmented';
import { isKid } from '../../lib/people';

interface Props {
	task?: Task;
	/** Who to preselect for a new task: a member, or null for everyone. */
	memberId?: string | null;
	/** A new task with no one picked yet (from the round +): Who has to be chosen. */
	blank?: boolean;
	/** A new one for a grown-up (or the household): starts as this. */
	start?: TaskKind;
	/** To Settings, to turn this device's alerts on. */
	onSettings: () => void;
	/** A new one starts as a goal, not a task. */
	goal?: boolean;
	members: Member[];
	onSave: (input: TaskInput) => void;
	onDelete: (task: Task) => void;
	onClose: () => void;
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const PRESETS: [string, number[]][] = [
	['Every day', EVERY_DAY],
	['Weekdays', [1, 2, 3, 4, 5]],
	['Weekends', [0, 6]],
];

const TODAY = () => dayKey(new Date());
/** A new reminder's time, and its day: today, or tomorrow once that's past. */
const REMIND_AT = '08:00';
const NOW = () => hhmm(new Date().toISOString());
const REMIND_DAY = () => (NOW() < REMIND_AT ? TODAY() : dayKey(addDays(new Date(), 1)));
/** What a new goal is worth unless changed: more than a moment, since it's a stretch. */
const GOAL_STARS = 5;
/** Quick picks for a one-time task's due date: today, tomorrow, and this Saturday. */
const DUE_PICKS = (): [string, string][] => [
	['Today', TODAY()],
	['Tomorrow', dayKey(addDays(new Date(), 1))],
	['End of week', dayKey(addDays(startOfWeek(new Date()), 6))],
];

// One letter per weekday in the display's language, Sunday first.
const sunday = startOfWeek(new Date());
const LETTERS = EVERY_DAY.map((d) => addDays(sunday, d).toLocaleDateString([], { weekday: 'short' }));

export default function TaskDialog({
	task,
	memberId: preset,
	blank,
	start = 'daily',
	onSettings,
	goal: startAsGoal,
	members,
	onSave,
	onDelete,
	onClose,
}: Props) {
	// The parent remounts this dialog for each open, so initial state is enough.
	// A task is required for the day; a goal is ticked any day they do it, for its stars.
	const [mode, setMode] = useState<'task' | 'goal'>(
		task ? (task.required ? 'task' : 'goal') : startAsGoal ? 'goal' : 'task',
	);
	const [title, setTitle] = useState(task?.title ?? '');
	// null means everyone: each person gets the task and ticks off their own. undefined: not picked yet.
	const [picked, setMemberId] = useState<string | null | undefined>(
		task
			? task.household
				? HOUSEHOLD
				: task.memberId
			: blank
				? undefined
				: preset !== undefined
					? preset
					: (members[0]?.id ?? null),
	);
	// For a grown-up or the household it's Daily or a one-time Task; no goals, stars or category.
	const grown = picked === HOUSEHOLD || members.some((m) => m.id === picked && !isKid(m));
	const isGoal = mode === 'goal' && !grown;
	const people = isGoal ? members.filter(isKid) : members;
	const memberId = picked;
	const [days, setDays] = useState<number[]>(task?.days ?? EVERY_DAY);
	// One-time: the last day it can be done (it's on the list until then, or until it's done).
	const [dueBy, setDueBy] = useState<string | null>(task ? task.dueBy : start === 'reminder' ? REMIND_DAY() : null);
	const [once, setOnce] = useState(task ? task.once : start !== 'daily');
	// The time it alerts, or none. A grown-up's one-time task with one is a Reminder.
	const [alert, setAlert] = useState<string | null>(task ? task.alert : start === 'reminder' ? REMIND_AT : null);
	const grownKind = kindOf({ once, alert });
	const push = usePush();
	function setGrownKind(kind: TaskKind) {
		setOnce(kind !== 'daily');
		setAlert(kind === 'reminder' ? (alert ?? REMIND_AT) : null);
		if (kind === 'reminder') setDueBy(dueBy ?? REMIND_DAY());
	}
	const [time, setTime] = useState<TaskTime | null>(task?.time ?? null);
	const [icon, setIcon] = useState<string | null>(task?.icon ?? null);
	// The icon picker opens under the name when the icon square is tapped.
	const [pickingIcon, setPickingIcon] = useState(false);
	const [category, setCategory] = useState<TaskCategory>(task?.required ? task.category : 'non_negotiable');
	const [points, setPoints] = useState(task && !task.required ? task.points : GOAL_STARS);
	// A goal picked from the list, or the activity for one of your own (saved to the list too).
	const library = useGoalLibrary().data ?? [];
	const fromList = library.find((x) => x.title.toLowerCase() === title.trim().toLowerCase());
	const [kind, setKind] = useState<MomentKind>('self_care');
	const { save: saveToList } = useGoalActions();
	// Goals on their list already: at most MAX_GOALS at once.
	const tasks = useTasks().data ?? [];
	const goalCount =
		memberId === undefined
			? 0
			: memberId === null
				? Math.max(0, ...people.map((m) => goalsOf(tasks, m.id, TODAY(), task?.id).length))
				: goalsOf(tasks, memberId, TODAY(), task?.id).length;
	const full = isGoal && goalCount >= MAX_GOALS;
	const who = members.find((m) => m.id === memberId);
	// Delete asks in a confirmation pop-up first.
	const [confirmDelete, setConfirmDelete] = useState(false);

	const problem = !title.trim()
		? isGoal
			? 'Pick or name a goal'
			: 'Add a task'
		: full
			? `That's ${MAX_GOALS} goals already`
			: memberId === undefined
				? "Pick who it's for"
				: !once && days.length === 0
					? 'Pick at least one day'
					: once && !grown && dueBy === null
						? 'Pick the day it has to be done by'
						: once && dueBy !== null && dueBy < TODAY() && (dueBy !== task?.dueBy || (task.keep && !grown))
							? 'Pick a due date from today on'
							: !isGoal && alert === ''
								? 'Pick a time'
								: !isGoal && once && alert && !dueBy
									? 'Pick the day'
									: !isGoal &&
										  !isGoal &&
										  once &&
										  alert &&
										  dueBy === TODAY() &&
										  alert <= NOW() &&
										  !(task && task.alert === alert && task.dueBy === dueBy)
										? 'Pick a time that’s still to come'
										: null;
	const same = (a: number[], b: number[]) => a.length === b.length && a.every((d) => b.includes(d));

	function submit(e: FormEvent) {
		e.preventDefault();
		if (!problem) {
			// A goal of your own joins the list, for any kid, until it's hidden.
			if (isGoal && !fromList && icon) saveToList.mutate({ title: title.trim(), emoji: icon, kind });
			onSave({
				title: title.trim(),
				memberId: memberId === HOUSEHOLD ? null : (memberId ?? null),
				days: once ? EVERY_DAY : [...days].sort(),
				time: isGoal || (grown && once) ? null : time,
				category: isGoal ? 'bonus' : category,
				required: !isGoal,
				points: isGoal ? points : 0,
				icon,
				dueBy: once ? dueBy : null,
				once,
				household: memberId === HOUSEHOLD,
				alert: isGoal ? null : alert,
			});
		}
	}

	const reminder = grown && grownKind === 'reminder';
	const whoPick = (
		<Fieldset
			label="Who"
			hint={
				memberId === HOUSEHOLD
					? 'Whoever ticks it finishes it for everyone. Grown-ups only.'
					: memberId === null
						? `${isGoal ? 'Every kid gets this goal' : 'Everyone gets this task'} and ticks off their own.`
						: undefined
			}
		>
			{[
				...people,
				...(isGoal ? [] : [{ id: HOUSEHOLD, name: 'Household', color: UNASSIGNED }]),
				{ id: null, name: isGoal ? 'All kids' : 'Everyone', color: UNASSIGNED },
			].map((m) => (
				<PickChip
					key={m.id ?? 'everyone'}
					name={m.name}
					color={m.color}
					on={memberId === m.id}
					onClick={() => setMemberId(m.id)}
				/>
			))}
		</Fieldset>
	);

	return (
		<>
			<Sheet
				label={task ? (isGoal ? 'Edit goal' : 'Edit task') : isGoal ? 'New goal' : 'New task'}
				onClose={onClose}
				onSubmit={submit}
			>
				<header className={sheet.head}>
					<h2 className={sheet.heading}>
						{task ? (isGoal ? 'Edit goal' : 'Edit task') : isGoal ? 'New goal' : 'New task'}
					</h2>
					<IconButton label="Close" icon="×" className={sheet.close} onClick={onClose} />
				</header>

				{/* From the round +, who it's for decides the rest. */}
				{blank && whoPick}
				{grown ? (
					<Segmented
						label="Daily, reminder or task"
						value={grownKind}
						onChange={setGrownKind}
						options={[
							{ id: 'daily', label: 'Daily' },
							{ id: 'reminder', label: 'Reminder' },
							{ id: 'task', label: 'Task' },
						]}
					/>
				) : (
					<Segmented
						label="Task or goal"
						value={mode}
						onChange={setMode}
						options={[
							{ id: 'task', label: 'Task', hint: 'Required for the day' },
							{ id: 'goal', label: 'Goal', hint: 'Earns stars any day they do it' },
						]}
					/>
				)}

				<Field label={isGoal ? 'Goal' : 'Task'}>
					<div className={c.titleRow}>
						{/* The chosen icon, shown before the name like on the Tasks page. Tap to pick one. */}
						<button
							type="button"
							className={c.iconPreview}
							aria-expanded={pickingIcon}
							aria-label={icon ? 'Change icon' : 'Add an icon'}
							onClick={() => setPickingIcon(!pickingIcon)}
						>
							{icon ?? '+'}
						</button>
						<Input
							placeholder={isGoal ? 'Pick a goal below, or type your own' : 'What needs doing?'}
							value={title}
							maxLength={80}
							autoFocus={!task}
							onChange={(e) => setTitle(e.target.value)}
						/>
					</div>
				</Field>
				{pickingIcon && (
					<IconPicker
						value={icon}
						featured={TASK_ICONS}
						onChange={(next) => {
							setIcon(next);
							setPickingIcon(false);
						}}
					/>
				)}
				{isGoal && title.trim() && !fromList && (
					<Fieldset
						label="Activity"
						hint={
							icon
								? 'Your own goal: it joins the goal list for every kid, until you hide it.'
								: 'Tap the square to give it a picture.'
						}
					>
						{MOMENT_KINDS.map((k) => (
							<Chip key={k.kind} icon={k.emoji} pressed={kind === k.kind} onClick={() => setKind(k.kind)}>
								{k.label}
							</Chip>
						))}
					</Fieldset>
				)}
				{isGoal && (
					<GoalPicker
						stage={who?.stage ?? null}
						picked={fromList?.key ?? null}
						onPick={(x) => {
							setTitle(x.title);
							setIcon(x.emoji);
						}}
					/>
				)}
				{!task && !isGoal && !grown && (
					<Fieldset label="Quick picks">
						{QUICK_TASKS.map((q) => (
							<Chip
								key={q.title}
								icon={q.icon}
								onClick={() => {
									setTitle(q.title);
									setIcon(q.icon);
								}}
							>
								{q.title}
							</Chip>
						))}
					</Fieldset>
				)}

				{!blank && whoPick}
				{full && (
					<p className={g.warning} role="status">
						{memberId === null ? 'Someone' : who?.name} has {MAX_GOALS} goals already, the most at once. Remove one from
						their list to add another.
						{!fromList && icon && title.trim() ? ' You can still save this one to the goal list for later.' : ''}
					</p>
				)}
				{isGoal && (
					<Fieldset label="Worth">
						<PointsStepper value={points} onChange={setPoints} max={50} />
					</Fieldset>
				)}

				{!(grown && once) && (
					<Fieldset label="Days">
						{PRESETS.map(([label, set]) => (
							<Chip
								key={label}
								pressed={!once && same(days, set)}
								onClick={() => {
									setDays(set);
									setOnce(false);
								}}
							>
								{label}
							</Chip>
						))}
						{!grown && (
							<Chip
								pressed={once}
								onClick={() => {
									setOnce(true);
									setDueBy(dueBy ?? TODAY());
								}}
							>
								One time
							</Chip>
						)}
					</Fieldset>
				)}
				{once ? (
					<>
						<div className={c.choices} role="group" aria-label="Due by">
							{grown && !reminder && (
								<Chip pressed={dueBy === null} onClick={() => setDueBy(null)}>
									No due date
								</Chip>
							)}
							{DUE_PICKS().map(([label, day]) => (
								<Chip key={label} pressed={dueBy === day} onClick={() => setDueBy(day)}>
									{label}
								</Chip>
							))}
							<DateInput
								value={dueBy ?? ''}
								min={TODAY()}
								aria-label="Due by"
								onChange={(e) => e.target.value && setDueBy(e.target.value)}
							/>
						</div>
						<p className={c.hint}>
							{grown
								? "On the list until it's done."
								: !dueBy
									? 'Pick the last day it can be done.'
									: dueBy === TODAY()
										? "Just today: it's gone tomorrow."
										: `On the list until it's done, through ${fromDayKey(dueBy).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}. Then it's gone.`}
						</p>
					</>
				) : (
					<div className={c.dayPicker} role="group" aria-label="Days it's due">
						{LETTERS.map((label, d) => {
							const on = days.includes(d);
							return (
								<button
									key={d}
									type="button"
									aria-pressed={on}
									className={`${c.dayToggle} ${on ? c.dayOn : ''}`}
									onClick={() => setDays(on ? days.filter((x) => x !== d) : [...days, d])}
								>
									{label}
								</button>
							);
						})}
					</div>
				)}

				{!isGoal && !(grown && once) && (
					<>
						<Fieldset label="Time of day">
							{TIMES.map((t) => (
								<Chip key={t.label} pressed={time === t.id} onClick={() => setTime(t.id)}>
									{t.label}
								</Chip>
							))}
						</Fieldset>

						{!grown && (
							<Fieldset label="Category" hint="Tasks are required: they count toward finishing the day.">
								{TASK_CATEGORIES.map((k) => (
									<Chip key={k.id} pressed={category === k.id} title={k.hint} onClick={() => setCategory(k.id)}>
										{k.label}
									</Chip>
								))}
							</Fieldset>
						)}
					</>
				)}

				{reminder && (
					<Field label="Time">
						<TimeInput value={alert ?? ''} onChange={(e) => setAlert(e.target.value)} />
					</Field>
				)}
				{!isGoal && !(grown && once) && (
					<div className={c.alertRow}>
						<span className={c.alertLabel}>Alert</span>
						{alert !== null && (
							<TimeInput value={alert} aria-label="Alert time" onChange={(e) => setAlert(e.target.value)} />
						)}
						<Switch on={alert !== null} onChange={(on) => setAlert(on ? REMIND_AT : null)} label="Alert" />
					</div>
				)}
				{!isGoal && alert !== null && (
					<p className={c.hint}>
						{memberId === HOUSEHOLD || (who && isKid(who))
							? "Alerts every grown-up's phone, unless it's done."
							: memberId === null
								? "Alerts each grown-up with a list who hasn't done theirs."
								: 'Alerts their phone, unless it’s done.'}{' '}
						{push.state === 'off' || push.state === 'blocked' || push.state === 'home-screen' ? (
							<>
								Alerts are off on this device.{' '}
								<Button variant="link" size="sm" onClick={onSettings}>
									Settings
								</Button>
							</>
						) : null}
					</p>
				)}

				{problem && title && <div className={c.problem}>{problem}</div>}

				<div className={sheet.actions}>
					{task && (
						<Button variant="danger" onClick={() => setConfirmDelete(true)}>
							Delete
						</Button>
					)}
					<span className={sheet.spacer} />
					<Button onClick={onClose}>Cancel</Button>
					{full && !fromList && icon && title.trim() ? (
						<Button
							variant="primary"
							disabled={saveToList.isPending}
							onClick={() => saveToList.mutate({ title: title.trim(), emoji: icon, kind }, { onSuccess: onClose })}
						>
							Save to the goal list
						</Button>
					) : (
						<Button variant="primary" type="submit" disabled={!!problem}>
							Save
						</Button>
					)}
				</div>
			</Sheet>
			{task && confirmDelete && (
				<ConfirmDialog
					title={`Delete "${task.title}"?`}
					confirmLabel={task.memberId ? 'Delete' : 'Delete for everyone'}
					onCancel={() => setConfirmDelete(false)}
					onConfirm={() => onDelete(task)}
				>
					{task.memberId
						? "Its ticks and any stars it earned will be removed too. This can't be undone."
						: "This task is shared, so it's removed for everyone, with all their ticks and stars. This can't be undone."}
				</ConfirmDialog>
			)}
		</>
	);
}
