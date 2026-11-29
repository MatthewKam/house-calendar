import { useMemo, useState, type CSSProperties } from 'react';
import { addDays, dayKey, fromDayKey, startOfWeek, longDate } from '../../lib/dates';
import { useSetTaskDone, useTasksDone } from '../../lib/queries';
import { didTask, dueOn } from '../../lib/tasks';
import type { Member, Task, TaskDone } from '../../lib/types';
import { TaskName, TaskTick } from './TaskBits';
import { StarIcon } from '../ui/icons';
import { IconButton } from '../ui/Button';
import { Segmented } from '../ui/Segmented';
import { feel } from '../../lib/haptics';
import s from './styles/Tasks.module.css';

type Period = 'week' | 'month';

interface Props {
	kid: Pick<Member, 'id'>;
	/** The kid's tasks (their own and everyone's). */
	tasks: Task[];
	today: string;
	/** Opening a task to change it (missing while the parent lock is on). */
	onEdit?: (task: Task) => void;
	/** The household's: finds out who's ticking (or unticking), then goes on. */
	who?: (ticked: boolean, then: (memberId: string) => void) => void;
	/** A grown-up's card, or the household's. */
	grownUp?: boolean;
}

const short = (d: Date) => d.toLocaleDateString([], { month: 'short', day: 'numeric' });

/**
 * A kid's history in place of today's list: a week (a row per task, a dot per day) or a month (a
 * calendar), paging back from now. Missed days can still be ticked.
 */
export default function TaskHistory({ kid, tasks: all, today, onEdit, who, grownUp }: Props) {
	// One-time tasks that stay until they're done are listed once they are, rather than missed every day till then.
	const tasks = all.filter((t) => !t.keep);
	const [period, setPeriod] = useState<Period>('week');
	// How many weeks or months back.
	const [back, setBack] = useState(0);
	// Day picked in the month calendar, to see and fix that day's ticks.
	const [pickedDay, setPickedDay] = useState<string | null>(null);

	const range = useMemo(() => {
		const day = fromDayKey(today);
		if (period === 'week') return { from: addDays(startOfWeek(day), -7 * back), days: 7 };
		const from = new Date(day.getFullYear(), day.getMonth() - back, 1);
		return { from, days: new Date(from.getFullYear(), from.getMonth() + 1, 0).getDate() };
	}, [period, back, today]);
	const rangeDays = useMemo(() => Array.from({ length: range.days }, (_, i) => addDays(range.from, i)), [range]);
	const done = useTasksDone(range.from, range.days).data ?? [];
	const setDone = useSetTaskDone(range.from, range.days);
	const toggle = (c: Task, day: string, ticked: boolean) => {
		const go = (memberId: string) => setDone.mutate({ taskId: c.id, memberId, day, done: !ticked });
		if (who) who(ticked, go);
		else go(kid.id);
	};
	const finished = all
		.filter((t) => t.keep)
		.flatMap((t) =>
			rangeDays
				.map(dayKey)
				.filter((d) => didTask(done, t, kid.id, d))
				.map((day) => ({ t, day })),
		)
		.sort((a, b) => a.day.localeCompare(b.day));

	const label =
		period === 'week'
			? back === 0
				? 'This week'
				: back === 1
					? 'Last week'
					: `${short(rangeDays[0])} – ${short(rangeDays[6])}`
			: range.from.toLocaleDateString([], { month: 'long', year: 'numeric' });

	return (
		<>
			<div className={s.historyTools}>
				<Segmented
					className={s.periods}
					label="History period"
					haptic="tap"
					value={period}
					onChange={(p) => {
						setPeriod(p);
						setBack(0);
						setPickedDay(null);
					}}
					options={[
						{ id: 'week', label: 'Week' },
						{ id: 'month', label: 'Month' },
					]}
				/>
				<div className={s.pager}>
					<IconButton
						variant="secondary"
						icon="‹"
						label={`Earlier ${period}`}
						onClick={() => {
							setBack(back + 1);
							setPickedDay(null);
						}}
					/>
					<span className={s.rangeLabel}>{label}</span>
					<IconButton
						variant="secondary"
						icon="›"
						label={`Later ${period}`}
						disabled={back === 0}
						onClick={() => {
							setBack(back - 1);
							setPickedDay(null);
						}}
					/>
				</div>
			</div>
			{period === 'week' ? (
				<WeekTable
					kid={kid}
					tasks={tasks}
					today={today}
					days={rangeDays}
					done={done}
					onToggle={toggle}
					onEdit={onEdit}
				/>
			) : (
				<MonthCalendar
					kid={kid}
					tasks={tasks}
					today={today}
					from={range.from}
					days={rangeDays}
					done={done}
					picked={pickedDay}
					onPick={setPickedDay}
					onToggle={toggle}
				/>
			)}
			{finished.length > 0 && (
				<div className={s.timeGroup}>
					<h3 className={s.timeHead}>Done</h3>
					<ul className={s.today}>
						{finished.map(({ t, day }) => (
							<li key={`${t.id}:${day}`}>
								<TaskTick
									task={t}
									ticked
									grownUp={kid.id}
									by={short(fromDayKey(day))}
									onToggle={() => toggle(t, day, true)}
								/>
							</li>
						))}
					</ul>
				</div>
			)}
			{/* A grown-up with nothing daily has no days to tap. */}
			{!(grownUp && tasks.length === 0) && (
				<p className={s.tip}>
					{period === 'week'
						? 'Forgot one? Tap a dashed day to mark it done.'
						: 'Tap a day to see its tasks and fix any that were missed.'}
				</p>
			)}
		</>
	);
}

/** Week: one row per task with a dot for each day, and how many due days were done. */
function WeekTable({
	kid,
	tasks,
	today,
	days,
	done,
	onToggle,
	onEdit,
}: {
	kid: Pick<Member, 'id'>;
	tasks: Task[];
	today: string;
	days: Date[];
	done: TaskDone[];
	onToggle: (c: Task, day: string, ticked: boolean) => void;
	onEdit?: (task: Task) => void;
}) {
	const cols = { '--cols': days.length } as CSSProperties;
	return (
		<div className={s.history}>
			<div className={`${s.historyRow} ${s.historyHead}`}>
				<span />
				<span className={s.cells} style={cols}>
					{days.map((d) => (
						<span key={dayKey(d)}>{d.toLocaleDateString([], { weekday: 'narrow' })}</span>
					))}
				</span>
				<span className={s.count}>Done</span>
			</div>
			{tasks.map((c) => {
				const due = days.filter((d) => dueOn(c, d, kid.id) && dayKey(d) <= today);
				const doneCount = due.filter((d) => didTask(done, c, kid.id, dayKey(d))).length;
				return (
					<div key={c.id} className={s.historyRow}>
						<button
							className={s.taskName}
							onClick={() => onEdit?.(c)}
							disabled={!onEdit}
							title={onEdit ? 'Change this task' : undefined}
						>
							<TaskName task={c} />
							{/* Today's list groups by part of the day; here a sun or moon tells morning and evening apart. */}
							{c.time && (
								<span
									className={s.partOfDay}
									title={c.time === 'morning' ? 'Morning' : 'Evening'}
									role="img"
									aria-label={c.time === 'morning' ? 'morning' : 'evening'}
								>
									{c.time === 'morning' ? '☀️' : '🌙'}
								</span>
							)}
						</button>
						<span className={s.cells} style={cols}>
							{days.map((d) => {
								const key = dayKey(d);
								if (!dueOn(c, d, kid.id)) {
									return (
										<span key={key} className={s.notDue} aria-label={`${key}: not due`}>
											·
										</span>
									);
								}
								const ticked = didTask(done, c, kid.id, key);
								const future = key > today;
								const state = ticked ? s.cellDone : future ? s.cellLater : key === today ? s.cellToday : s.cellMissed;
								return (
									<button
										key={key}
										className={`${s.cell} ${state}`}
										disabled={future}
										aria-label={`${c.title}, ${d.toLocaleDateString([], { weekday: 'long' })}: ${ticked ? 'done' : future ? 'coming up' : 'not done'}`}
										onClick={() => {
											feel(ticked ? 'select' : 'done');
											onToggle(c, key, ticked);
										}}
									>
										{ticked ? '✓' : ''}
									</button>
								);
							})}
						</span>
						<span className={s.count}>{due.length ? `${doneCount}/${due.length}` : '–'}</span>
					</div>
				);
			})}
		</div>
	);
}

/**
 * Month: a calendar. Each day fills with the kid's color as far as its required tasks were done,
 * shows a ✓ when all were, and the stars earned. Tap a day to see (and fix) its tasks.
 */
function MonthCalendar({
	kid,
	tasks,
	today,
	from,
	days,
	done,
	picked,
	onPick,
	onToggle,
}: {
	kid: Pick<Member, 'id'>;
	tasks: Task[];
	today: string;
	from: Date;
	days: Date[];
	done: TaskDone[];
	picked: string | null;
	onPick: (day: string | null) => void;
	onToggle: (c: Task, day: string, ticked: boolean) => void;
}) {
	const weekdays = Array.from({ length: 7 }, (_, i) =>
		addDays(startOfWeek(from), i).toLocaleDateString([], { weekday: 'narrow' }),
	);
	const pickedDate = picked ? fromDayKey(picked) : null;
	const pickedTasks = pickedDate ? tasks.filter((c) => dueOn(c, pickedDate, kid.id)) : [];
	return (
		<>
			<div className={s.monthGrid}>
				{weekdays.map((w, i) => (
					<span key={i} className={s.monthDow}>
						{w}
					</span>
				))}
				{Array.from({ length: from.getDay() }, (_, i) => (
					<span key={`b${i}`} />
				))}
				{days.map((d) => {
					const key = dayKey(d);
					const required = tasks.filter((c) => c.required && dueOn(c, d, kid.id));
					const doneReq = required.filter((c) => didTask(done, c, kid.id, key)).length;
					const earned = done
						.filter((x) => x.memberId === kid.id && x.day === key)
						.reduce((sum, x) => sum + (x.points ?? 0), 0);
					const future = key > today;
					const pct = required.length ? Math.round((doneReq / required.length) * 100) : 0;
					const complete = required.length > 0 && doneReq === required.length;
					return (
						<button
							key={key}
							className={`${s.monthDay} ${future ? s.monthFuture : ''} ${key === today ? s.monthToday : ''} ${picked === key ? s.monthPicked : ''} ${complete ? s.monthComplete : ''}`}
							style={{ '--fill': `${pct}%` } as CSSProperties}
							disabled={future}
							aria-label={`${d.toLocaleDateString([], { month: 'long', day: 'numeric' })}: ${required.length ? `${doneReq} of ${required.length} required done` : 'nothing required'}${earned ? `, ${earned} stars` : ''}`}
							onClick={() => onPick(picked === key ? null : key)}
						>
							<span className={s.monthNum}>{d.getDate()}</span>
							{complete && <span className={s.monthCheck}>✓</span>}
							{earned > 0 && (
								<span className={s.monthStars}>
									{earned}
									<StarIcon className={s.star} />
								</span>
							)}
						</button>
					);
				})}
			</div>
			{pickedDate && (
				<div className={s.dayDetail}>
					<h3 className={s.timeHead}>{longDate(pickedDate)}</h3>
					{pickedTasks.length === 0 && <p className={s.none}>Nothing was due.</p>}
					<ul className={s.today}>
						{pickedTasks.map((c) => {
							const ticked = didTask(done, c, kid.id, picked!);
							return (
								<li key={c.id}>
									<TaskTick task={c} ticked={ticked} onToggle={() => onToggle(c, picked!, ticked)} />
								</li>
							);
						})}
					</ul>
				</div>
			)}
		</>
	);
}
