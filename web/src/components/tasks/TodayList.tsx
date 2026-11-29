import { fromDayKey } from '../../lib/dates';
import { didTask, dueOn, isOver, tasksInOrder, TIMES } from '../../lib/tasks';
import type { Member, Task, TaskDone } from '../../lib/types';
import SortableList from '../ui/SortableList';
import { TaskName, TaskTags, TaskTick } from './TaskBits';
import { GripIcon, PencilIcon, TrashIcon } from '../ui/icons';
import { Button, IconButton } from '../ui/Button';
import s from './styles/Tasks.module.css';

interface Props {
	kid: Pick<Member, 'id'>;
	/** The kid's tasks (their own and everyone's). */
	tasks: Task[];
	done: TaskDone[];
	today: string;
	/** Edit mode: every task, to reorder, change or delete, with no tick buttons. */
	editing: boolean;
	onTick: (task: Task, ticked: boolean) => void;
	onEdit: (task: Task) => void;
	onDelete: (task: Task) => void;
	/** A group (one part of the day) was dragged into a new order. */
	onReorder: (ids: string[]) => void;
	/** Whether a group ("Morning", "Goals") is folded away, and folding or opening one. */
	folded: (group: string) => boolean;
	onFold: (group: string, folded: boolean) => void;
	/** A grown-up's card, or the household's: Daily (by part of the day), then one-time Tasks. */
	grownUp?: boolean;
	/** Grown-ups: add to a section (once: to Tasks). Missing while the parent lock is on. */
	onAdd?: (once: boolean) => void;
	/** Who ticked a task today, by name (the household's). */
	by?: (task: Task) => string | undefined;
}

/** Required tasks by part of the day, then goals in their own section. */
const GROUPS: { label: string; has: (c: Task) => boolean }[] = [
	...TIMES.map((t) => ({ label: t.label, has: (c: Task) => c.required && c.time === t.id })),
	{ label: 'Goals', has: (c: Task) => !c.required },
];

/** A grown-up's sections. To put in order, Daily is by part of the day. */
const SECTIONS: { label: string; once: boolean; has: (c: Task) => boolean }[] = [
	{ label: 'Daily', once: false, has: (c) => !c.once },
	{ label: 'Tasks', once: true, has: (c) => c.once },
];
const ORDER_GROUPS = [
	...TIMES.map((t) => ({ label: `Daily · ${t.label}`, has: (c: Task) => !c.once && c.time === t.id })),
	SECTIONS[1],
];
const partOfDay = (c: Task) => TIMES.findIndex((t) => t.id === c.time);

/**
 * A kid's tasks for today by part of the day, then their goals (ticked any day they do them, for
 * stars), each folding away with a tap on its heading. A grown-up's are Daily and Tasks. Or (editing) all of them, in order.
 */
export default function TodayList({
	kid,
	tasks,
	done,
	today,
	editing,
	onTick,
	onEdit,
	onDelete,
	onReorder,
	folded,
	onFold,
	grownUp,
	onAdd,
	by,
}: Props) {
	if (editing) {
		// Drag a row by its handle to reorder it within its part of the day.
		return (
			<>
				{(grownUp ? ORDER_GROUPS : GROUPS).map((gr) => {
					const group = tasks.filter((c) => gr.has(c) && !isOver(c, kid.id, today));
					if (group.length === 0) return null;
					return (
						<div key={gr.label} className={s.timeGroup}>
							<h3 className={s.timeHead}>{gr.label}</h3>
							<SortableList
								items={group}
								getId={(c) => c.id}
								onReorder={onReorder}
								className={s.editList}
								draggingClass={s.dragging}
							>
								{(c, handle) => (
									<div className={s.editRow}>
										<span className={s.grip} {...handle}>
											<GripIcon />
										</span>
										<span className={s.editTitle}>
											<TaskName task={c} /> <TaskTags task={c} grownUp={grownUp ? kid.id : undefined} />
										</span>
										<div>
											<IconButton
												className={s.rowIcon}
												icon={<PencilIcon />}
												label={`Edit ${c.title}`}
												onClick={() => onEdit(c)}
											/>
											<IconButton
												className={s.rowIcon}
												icon={<TrashIcon />}
												label={`Delete ${c.title}`}
												onClick={() => onDelete(c)}
											/>
										</div>
									</div>
								)}
							</SortableList>
						</div>
					);
				})}
			</>
		);
	}
	const dueToday = tasks.filter((c) => dueOn(c, fromDayKey(today), kid.id));
	const groups = grownUp
		? SECTIONS.map(({ label, once, has }) => {
				const all = dueToday.filter(has);
				return {
					label,
					once,
					group: once ? tasksInOrder(all, kid.id, today) : [...all].sort((a, b) => partOfDay(a) - partOfDay(b)),
				};
			})
		: GROUPS.map((gr) => ({ label: gr.label, once: false, group: dueToday.filter(gr.has) }));
	return (
		<>
			{/* By part of the day: Morning, Anytime, Evening; then Goals. A grown-up's: Daily, then Tasks (to add to). */}
			{groups.map((gr) => {
				const { group } = gr;
				const add = grownUp && onAdd;
				if (group.length === 0 && !add) return null;
				const shut = folded(gr.label);
				const ticked = group.filter((c) => didTask(done, c, kid.id, today)).length;
				return (
					<div key={gr.label} className={s.timeGroup}>
						<h3 className={s.timeHead}>
							<button
								type="button"
								className={s.foldHead}
								aria-expanded={!shut}
								onClick={() => onFold(gr.label, !shut)}
							>
								<span className={s.chevron} aria-hidden="true">
									{shut ? '▸' : '▾'}
								</span>
								{gr.label}
								{/* Folded: how far along it is. */}
								{shut && group.length > 0 && (
									<span className={s.foldCount}>
										· {ticked === group.length ? 'All done ✓' : `${ticked} of ${group.length}`}
									</span>
								)}
							</button>
						</h3>
						{!shut && group.length > 0 && (
							<ul className={s.today}>
								{group.map((c) => {
									const ticked = didTask(done, c, kid.id, today);
									return (
										<li key={c.id}>
											<TaskTick
												task={c}
												ticked={ticked}
												onToggle={() => onTick(c, ticked)}
												grownUp={grownUp ? kid.id : undefined}
												by={by?.(c)}
											/>
										</li>
									);
								})}
							</ul>
						)}
						{!shut && add && (
							<div className={s.addRow}>
								<Button variant="quiet" size="sm" icon="+" onClick={() => add(gr.once)}>
									{gr.once ? 'Add task' : 'Add daily'}
								</Button>
							</div>
						)}
					</div>
				);
			})}
			{dueToday.length === 0 && !(grownUp && onAdd) && <p className={s.none}>Nothing due today.</p>}
		</>
	);
}
