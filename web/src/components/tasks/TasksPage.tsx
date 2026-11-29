import { useMemo, useState, type CSSProperties } from 'react';
import { fromDayKey, startOfWeek, longDate } from '../../lib/dates';
import {
	useTasks,
	useTasksDone,
	useDeleteTask,
	useSetTaskDone,
	useReorderTasks,
	useBuckets,
	useMoments,
	useMomentActions,
	usePotty,
	usePottyActions,
} from '../../lib/queries';
import { cardTasks, taskProgress, percent } from '../../lib/tasks';
import type { Task, Member, Moment } from '../../lib/types';
import { momentKind } from '../../lib/moments';
import KidHeader from './KidHeader';
import TodayList from './TodayList';
import TaskHistory from './TaskHistory';
import ConfirmDialog from '../ui/ConfirmDialog';
import MomentDialog from './MomentDialog';
import PottyCard from './PottyCard';
import panel from '../calendar/styles/DayPanel.module.css';
import { Loading, Skeleton } from '../ui/Skeleton';
import Problem, { loadProblem } from '../ui/Problem';
import { Button } from '../ui/Button';
import { tapArea } from '../../lib/haptics';
import s from './styles/Tasks.module.css';
import { isKid } from '../../lib/people';
import { useFolded } from '../../lib/useFolded';

interface Props {
	today: string;
	members: Member[];
	/** Header filter (unused here: every kid with tasks is shown). */
	focus: string | null;
	/** Add a task (or, with `goal`, a goal) for a kid. */
	onAdd: (memberId?: string, goal?: boolean) => void;
	onEdit: (task: Task) => void;
	/** The parent lock is on: tasks can be ticked, but not added, changed or deleted. */
	locked?: boolean;
}

/**
 * The Tasks page (in place of the calendar): every kid's tasks for today, side by side.
 * Each card's History link swaps its checklist for a week or month report, where missed days can still be ticked.
 */
export default function TasksPage({ today, members, onAdd, onEdit, locked }: Props) {
	const thisWeek = useMemo(() => startOfWeek(fromDayKey(today)), [today]);
	const tasksQuery = useTasks();
	const tasks = tasksQuery.data ?? [];
	const done = useTasksDone(thisWeek).data ?? [];
	const setDone = useSetTaskDone(thisWeek);
	const deleteTask = useDeleteTask();
	const reorder = useReorderTasks();
	// The day's bar counts required tasks only; extras earn stars instead.
	const progress = taskProgress(
		tasks,
		done,
		today,
		members.map((m) => m.id),
	);
	const buckets = useBuckets().data ?? [];
	const moments = useMoments(today).data ?? [];
	// Caught being good is open.
	const [catching, setCatching] = useState(false);
	// A sticker tapped on a kid's card, asking whether to take it back.
	const [unsticking, setUnsticking] = useState<{ kid: Member; moment: Moment } | null>(null);
	const momentActions = useMomentActions();
	const potty = usePotty().data ?? [];
	const pottyActions = usePottyActions();
	// Whose card is showing its history instead of today's list (one at a time).
	const [historyKid, setHistoryKid] = useState<string | null>(null);
	// Edit mode lists every task with edit and delete, and hides the tick buttons so nothing gets ticked by accident.
	const [editing, setEditing] = useState(false);
	// Kids' cards and their task groups folded away on this device (by kid, and kid and group).
	const folds = useFolded('sprig:task-groups-folded');
	// Locked again (timed out, say) while editing: back to ticking.
	if (locked && editing) setEditing(false);
	// The trash button asks in a pop-up first, since deleting also removes the task's history.
	const [toDelete, setToDelete] = useState<Task | null>(null);

	/** A group (one kid's morning, say) was dragged into a new order: slot it back among all tasks. */
	function reorderGroup(groupIds: string[]) {
		const inGroup = new Set(groupIds);
		let next = 0;
		reorder.mutate(tasks.map((t) => (inGroup.has(t.id) ? groupIds[next++] : t.id)));
	}

	// Everyone has the shared tasks (but not the kids' goals), so with any of those every member gets a card. Kids (anyone with
	// a stage below adult) always get one, for their goals and stickers.
	const kids = members.filter((m) => cardTasks(tasks, m).length > 0 || isKid(m));

	return (
		<section className={s.page} aria-label="Tasks" {...tapArea}>
			<header className={s.pageHead}>
				<div>
					<h1 className={s.pageTitle}>Tasks</h1>
					<div className={panel.dow}>{longDate(fromDayKey(today))}</div>
				</div>
				<div className={s.headButtons}>
					{!locked && kids.some(isKid) && (
						<Button icon="✨" onClick={() => setCatching(true)}>
							Caught being good
						</Button>
					)}
				</div>
			</header>

			<div className={s.scroll}>
				{/* Loading: a card's shape for each kid, not "No tasks yet". */}
				{tasksQuery.isError ? (
					<Problem
						kind="page"
						message={loadProblem('tasks', tasksQuery.error)}
						onRetry={() => void tasksQuery.refetch()}
					/>
				) : tasksQuery.isPending ? (
					<Loading label="Loading tasks" className={s.board}>
						{/* One for each kid, or two while the family is still loading. */}
						{Array.from({ length: kids.length || 2 }, (_, i) => (
							<Skeleton key={i} height="16rem" />
						))}
					</Loading>
				) : (
					<>
						{tasks.length === 0 && (
							<p className={s.none}>
								No tasks yet. Add one for each kid and pick the days it's due; they tick it off here.
							</p>
						)}
						<div className={s.board}>
							{kids.map((kid) => {
								const mine = cardTasks(tasks, kid);
								const showHistory = historyKid === kid.id;
								// Each group folds by itself; a tap on the header folds everything under it.
								const groupId = (group: string) => `${kid.id}:${group}`;
								const folded = folds.isFolded(kid.id) && !editing;
								return (
									<section
										key={kid.id}
										className={s.kid}
										style={{ '--c': kid.color, '--p': `${percent(progress.get(kid.id))}%` } as CSSProperties}
									>
										<KidHeader
											kid={kid}
											progress={progress.get(kid.id)}
											stars={isKid(kid) ? (buckets.find((b) => b.memberId === kid.id)?.stars ?? 0) : undefined}
											showHistory={showHistory}
											onHistory={() => {
												setHistoryKid(showHistory ? null : kid.id);
												folds.fold([kid.id], false, true);
											}}
											moments={moments.filter((mo) => mo.memberId === kid.id)}
											onMoment={locked ? undefined : (moment) => setUnsticking({ kid, moment })}
											folded={folded}
											onFold={editing ? undefined : (on) => folds.fold([kid.id], on)}
										/>
										{!folded && !showHistory && potty.some((c) => c.memberId === kid.id) && (
											<PottyCard
												kid={kid}
												chart={potty.find((c) => c.memberId === kid.id)!}
												canEdit={!locked}
												compact
												foldable
											/>
										)}
										{folded ? null : showHistory ? (
											<TaskHistory kid={kid} tasks={mine} today={today} onEdit={locked ? undefined : onEdit} />
										) : (
											<>
												<TodayList
													kid={kid}
													tasks={mine}
													done={done}
													today={today}
													editing={editing}
													onTick={(c, ticked) =>
														setDone.mutate({ taskId: c.id, memberId: kid.id, day: today, done: !ticked })
													}
													onEdit={onEdit}
													onDelete={setToDelete}
													onReorder={reorderGroup}
													folded={(group) => folds.isFolded(groupId(group))}
													onFold={(group, on) => folds.fold([groupId(group)], on)}
												/>
												{!editing && !locked && (
													<div className={s.addRow}>
														<Button variant="quiet" size="sm" icon="+" onClick={() => onAdd(kid.id)}>
															Add task/goal
														</Button>
														{/* Potty training is for the littlest (under 4); a chart already going stays. */}
														{kid.stage === 'little' && !potty.some((c) => c.memberId === kid.id) && (
															<Button
																variant="quiet"
																size="sm"
																icon="🚽"
																disabled={pottyActions.setOn.isPending}
																onClick={() => pottyActions.setOn.mutate({ memberId: kid.id, on: true })}
															>
																Start potty chart
															</Button>
														)}
													</div>
												)}
											</>
										)}
									</section>
								);
							})}
						</div>
					</>
				)}
			</div>

			{/* Bottom bar: switch on edit mode. */}
			<div className={s.actions}>
				{tasks.length > 0 && !locked && (
					<Button
						variant={editing ? 'primary' : 'secondary'}
						aria-pressed={editing}
						onClick={() => setEditing(!editing)}
					>
						{editing ? 'Done editing' : 'Edit tasks'}
					</Button>
				)}
			</div>

			{toDelete && (
				<ConfirmDialog
					title={`Delete "${toDelete.title}"?`}
					confirmLabel={toDelete.memberId ? 'Delete' : 'Delete for everyone'}
					onCancel={() => setToDelete(null)}
					onConfirm={() => {
						deleteTask.mutate(toDelete.id);
						setToDelete(null);
					}}
				>
					{toDelete.memberId
						? "Its ticks and any stars it earned will be removed too (out of jars, if they're in one). This can't be undone."
						: "This task is shared, so it's removed for everyone, with all their ticks and stars. This can't be undone."}
				</ConfirmDialog>
			)}
			{catching && <MomentDialog kids={kids.filter(isKid)} today={today} onClose={() => setCatching(false)} />}
			{unsticking && (
				<ConfirmDialog
					title={`Remove ${unsticking.kid.name}'s ${momentKind(unsticking.moment.kind).label.toLowerCase()} sticker?`}
					confirmLabel="Remove"
					onCancel={() => {
						momentActions.remove.reset();
						setUnsticking(null);
					}}
					onConfirm={() => momentActions.remove.mutate(unsticking.moment.id, { onSuccess: () => setUnsticking(null) })}
				>
					{momentKind(unsticking.moment.kind).emoji} {unsticking.moment.note ?? 'Caught being good today.'}
					{unsticking.moment.stars > 0 &&
						` Its ${unsticking.moment.stars} ${unsticking.moment.stars === 1 ? 'star goes' : 'stars go'} too.`}
					{/* Not once its stars are in a jar. */}
					{momentActions.remove.isError && <p className={s.problem}>{momentActions.remove.error.message}</p>}
				</ConfirmDialog>
			)}
		</section>
	);
}
