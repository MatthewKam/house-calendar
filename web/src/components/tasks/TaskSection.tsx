import { didTask } from '../../lib/tasks';
import type { Task, TaskDone } from '../../lib/types';
import { TaskTick } from './TaskBits';
import s from './styles/Tasks.module.css';

interface Props {
	label: string;
	tasks: Task[];
	/** Whose card it's on: a member's id, or HOUSEHOLD. */
	owner: string;
	done: TaskDone[];
	today: string;
	shut: boolean;
	onFold: (shut: boolean) => void;
	onTick: (task: Task, ticked: boolean) => void;
	/** Said when it has nothing in it. */
	none?: string;
	/** A grown-up's card, or the household's. */
	grownUp?: boolean;
	/** Who ticked a task today, by name (the household's). */
	by?: (task: Task) => string | undefined;
}

/** Part of a task list (Morning, Reminders), to tick off; a tap on its heading folds it away. */
export default function TaskSection({
	label,
	tasks,
	owner,
	done,
	today,
	shut,
	onFold,
	onTick,
	none,
	grownUp,
	by,
}: Props) {
	const ticked = tasks.filter((c) => didTask(done, c, owner, today)).length;
	return (
		<div className={s.timeGroup}>
			<h3 className={s.timeHead}>
				<button type="button" className={s.foldHead} aria-expanded={!shut} onClick={() => onFold(!shut)}>
					<span className={s.chevron} aria-hidden="true">
						{shut ? '▸' : '▾'}
					</span>
					{label}
					{/* Folded: how far along it is. */}
					{shut && tasks.length > 0 && (
						<span className={s.foldCount}>
							· {ticked === tasks.length ? 'All done ✓' : `${ticked} of ${tasks.length}`}
						</span>
					)}
				</button>
			</h3>
			{!shut && tasks.length > 0 && (
				<ul className={s.today}>
					{tasks.map((c) => {
						const on = didTask(done, c, owner, today);
						return (
							<li key={c.id}>
								<TaskTick
									task={c}
									ticked={on}
									onToggle={() => onTick(c, on)}
									grownUp={grownUp ? owner : undefined}
									by={by?.(c)}
								/>
							</li>
						);
					})}
				</ul>
			)}
			{!shut && tasks.length === 0 && none && <p className={s.none}>{none}</p>}
		</div>
	);
}
