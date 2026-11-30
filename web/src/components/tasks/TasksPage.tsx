import { useMemo, useState, type CSSProperties } from 'react';
import { fromDayKey, startOfWeek, longDate } from '../../lib/dates';
import {
	useAuthStatus,
	useTaskListActions,
	useTaskLists,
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
import { cardTasks, HOUSEHOLD, taskProgress, percent } from '../../lib/tasks';
import type { Task, Member, Moment } from '../../lib/types';
import { UNASSIGNED } from '../../lib/color';
import { PickChip } from '../ui/NameChip';
import Sheet from '../ui/Sheet';
import sheet from '../ui/styles/Sheet.module.css';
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

/** Someone with a card: a person, or the household. */
type Person = Pick<Member, 'id' | 'name' | 'color' | 'stage'>;
const HOME: Person = { id: HOUSEHOLD, name: 'Household', color: UNASSIGNED, stage: 'adult' };

interface Props {
	today: string;
	members: Member[];
	/** Header filter (unused here: every kid with tasks is shown). */
	focus: string | null;
	/** Add a task for someone (or HOUSEHOLD); the sheet asks which kind. */
	onAdd: (memberId?: string) => void;
	onEdit: (task: Task) => void;
	/** The parent lock is on: tasks can be ticked, but not added, changed or deleted. */
	locked?: boolean;
}

/**
 * The Tasks page (in place of the calendar): every kid's tasks for today, side by side, then every grown-up's
 * (whoever's device it is first) and the household's.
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
	const progress = taskProgress(tasks, done, today, [...members, HOME]);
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

	const auth = useAuthStatus().data;
	const signedIn = auth?.signedIn ? auth : null;
	const kids = members.filter(isKid);
	const grownUps = members.filter((m) => !isKid(m));
	// Who's using it: signed in on this device, or whose PIN unlocked it. Their card is the grown-ups' first.
	const named = grownUps.filter((m) => m.name === signedIn?.unlockedBy);
	const me = grownUps.find((m) => m.id === signedIn?.memberId) ?? (named.length === 1 ? named[0] : undefined);
	// A card for each list someone made. The household's is for grown-ups: not on a locked screen.
	const listsQuery = useTaskLists();
	const lists = listsQuery.data ?? [];
	const listActions = useTaskListActions();
	const people: Person[] = [
		...kids,
		...(me ? [me] : []),
		...grownUps.filter((m) => m !== me),
		...(locked ? [] : [HOME]),
	];
	const cards = people.filter((p) => lists.includes(p.id));
	const without = people.filter((p) => !lists.includes(p.id));
	// + Add list: picking whose; Delete list: whose, asking first.
	const [addingList, setAddingList] = useState(false);
	const [listToDelete, setListToDelete] = useState<Person | null>(null);
	const ownTasks = (p: Person) => tasks.filter((t) => (p.id === HOUSEHOLD ? t.household : t.memberId === p.id)).length;
	// A household task is being ticked by someone not known yet: who, then go on.
	const [asking, setAsking] = useState<{ then: (memberId: string) => void } | null>(null);
	function who(ticked: boolean, then: (memberId: string) => void) {
		// Unticking is anyone's, so it doesn't matter whose.
		const known = me ?? (ticked || grownUps.length === 1 ? grownUps[0] : undefined);
		if (known) then(known.id);
		else setAsking({ then });
	}
	const by = (t: Task) =>
		members.find((m) => m.id === done.find((d) => d.taskId === t.id && d.day === today)?.memberId)?.name;

	return (
		<section className={s.page} aria-label="Tasks" {...tapArea}>
			<header className={s.pageHead}>
				<div>
					<h1 className={s.pageTitle}>Tasks</h1>
					<div className={panel.dow}>{longDate(fromDayKey(today))}</div>
				</div>
				<div className={s.headButtons}>
					{!locked && kids.length > 0 && (
						<Button icon="✨" onClick={() => setCatching(true)}>
							Caught being good
						</Button>
					)}
				</div>
			</header>

			<div className={s.scroll}>
				{/* Loading: a card's shape for each kid, not "No tasks yet". */}
				{tasksQuery.isError || listsQuery.isError ? (
					<Problem
						kind="page"
						message={loadProblem('tasks', tasksQuery.error ?? listsQuery.error)}
						onRetry={() => void Promise.all([tasksQuery.refetch(), listsQuery.refetch()])}
					/>
				) : tasksQuery.isPending || listsQuery.isPending ? (
					<Loading label="Loading tasks" className={s.board}>
						{/* One for each kid, or two while the family is still loading. */}
						{Array.from({ length: kids.length || 2 }, (_, i) => (
							<Skeleton key={i} height="16rem" />
						))}
					</Loading>
				) : (
					<>
						{cards.length === 0 && (
							<p className={s.none}>No lists yet. Add one for anyone, with the tasks they tick off.</p>
						)}
						<div className={s.board}>
							{cards.map((kid) => {
								const grownUp = !isKid(kid);
								// Not for the household's card.
								const member = members.find((m) => m.id === kid.id);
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
											grownUp={grownUp}
											progress={progress.get(kid.id)}
											stars={!grownUp ? (buckets.find((b) => b.memberId === kid.id)?.stars ?? 0) : undefined}
											add={
												!locked &&
												!editing &&
												!folded &&
												!showHistory && (
													<Button variant="quiet" size="sm" icon="+" onClick={() => onAdd(kid.id)}>
														{grownUp ? 'Add task' : 'Add task/goal'}
													</Button>
												)
											}
											showHistory={showHistory}
											onHistory={() => {
												setHistoryKid(showHistory ? null : kid.id);
												folds.fold([kid.id], false, true);
											}}
											moments={moments.filter((mo) => mo.memberId === kid.id)}
											onMoment={locked || !member ? undefined : (moment) => setUnsticking({ kid: member, moment })}
											folded={folded}
											onFold={editing ? undefined : (on) => folds.fold([kid.id], on)}
										/>
										{!folded && !showHistory && member && potty.some((c) => c.memberId === kid.id) && (
											<PottyCard
												kid={member}
												chart={potty.find((c) => c.memberId === kid.id)!}
												canEdit={!locked}
												compact
												foldable
											/>
										)}
										{folded ? null : showHistory ? (
											<TaskHistory
												kid={kid}
												tasks={mine}
												today={today}
												onEdit={locked ? undefined : onEdit}
												grownUp={grownUp}
												who={kid.id === HOUSEHOLD ? who : undefined}
											/>
										) : (
											<>
												<TodayList
													kid={kid}
													tasks={mine}
													done={done}
													today={today}
													editing={editing}
													onTick={(c, ticked) => {
														const go = (memberId: string) =>
															setDone.mutate({ taskId: c.id, memberId, day: today, done: !ticked });
														if (c.household) who(ticked, go);
														else go(kid.id);
													}}
													grownUp={grownUp}
													by={kid.id === HOUSEHOLD ? by : undefined}
													onEdit={onEdit}
													onDelete={setToDelete}
													onReorder={reorderGroup}
													folded={(group) => folds.isFolded(groupId(group))}
													onFold={(group, on) => folds.fold([groupId(group)], on)}
												/>
												{!editing &&
													!locked &&
													/* Potty training is for the littlest (under 4); a chart already going stays. */
													kid.stage === 'little' &&
													!potty.some((c) => c.memberId === kid.id) && (
														<div className={s.addRow}>
															<Button
																variant="quiet"
																size="sm"
																icon="🚽"
																disabled={pottyActions.setOn.isPending}
																onClick={() => pottyActions.setOn.mutate({ memberId: kid.id, on: true })}
															>
																Start potty chart
															</Button>
														</div>
													)}
												{editing && (
													<div className={s.addRow}>
														<Button variant="danger" size="sm" onClick={() => setListToDelete(kid)}>
															Delete list
														</Button>
													</div>
												)}
											</>
										)}
									</section>
								);
							})}
						</div>
						{!locked && without.length > 0 && (
							<div>
								<Button icon="+" onClick={() => setAddingList(true)}>
									Add list
								</Button>
							</div>
						)}
					</>
				)}
			</div>

			{/* Bottom bar: switch on edit mode. */}
			<div className={s.actions}>
				{cards.length > 0 && !locked && (
					<Button
						variant={editing ? 'primary' : 'secondary'}
						aria-pressed={editing}
						onClick={() => setEditing(!editing)}
					>
						{editing ? 'Done editing' : 'Edit tasks'}
					</Button>
				)}
			</div>

			{addingList && (
				<Sheet label="Add list" onClose={() => setAddingList(false)} className={sheet.confirm}>
					<h2 className={sheet.heading}>Whose list?</h2>
					<div className={s.choices}>
						{without.map((p) => (
							<PickChip
								key={p.id}
								name={p.name}
								color={p.color}
								on={false}
								onClick={() => {
									listActions.add.mutate(p.id);
									setAddingList(false);
								}}
							/>
						))}
					</div>
				</Sheet>
			)}
			{listToDelete && (
				<ConfirmDialog
					title={listToDelete.id === HOUSEHOLD ? 'Delete the Household list?' : `Delete ${listToDelete.name}'s list?`}
					confirmLabel="Delete"
					onCancel={() => setListToDelete(null)}
					onConfirm={() => {
						listActions.remove.mutate(listToDelete.id);
						setListToDelete(null);
					}}
				>
					{ownTasks(listToDelete) > 0
						? `Its ${ownTasks(listToDelete) === 1 ? 'task and its' : `${ownTasks(listToDelete)} tasks and their`} history go for good. This can't be undone.`
						: 'It has no tasks of its own.'}
					{isKid(listToDelete) && ` ${listToDelete.name}'s stars stay.`}
				</ConfirmDialog>
			)}
			{asking && (
				<Sheet label="Who did it?" onClose={() => setAsking(null)} className={sheet.confirm}>
					<h2 className={sheet.heading}>Who did it?</h2>
					<div className={s.choices}>
						{grownUps.map((m) => (
							<PickChip
								key={m.id}
								name={m.name}
								color={m.color}
								on={false}
								onClick={() => {
									asking.then(m.id);
									setAsking(null);
								}}
							/>
						))}
					</div>
				</Sheet>
			)}
			{toDelete && (
				<ConfirmDialog
					title={`Delete "${toDelete.title}"?`}
					confirmLabel={toDelete.memberId || toDelete.household ? 'Delete' : 'Delete for everyone'}
					onCancel={() => setToDelete(null)}
					onConfirm={() => {
						deleteTask.mutate(toDelete.id);
						setToDelete(null);
					}}
				>
					{toDelete.memberId || toDelete.household
						? "Its ticks and any stars it earned will be removed too (out of jars, if they're in one). This can't be undone."
						: "This task is shared, so it's removed for everyone, with all their ticks and stars. This can't be undone."}
				</ConfirmDialog>
			)}
			{catching && <MomentDialog kids={kids} today={today} onClose={() => setCatching(false)} />}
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
