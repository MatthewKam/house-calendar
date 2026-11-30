import { useState, type CSSProperties } from 'react';
import { useTaskLists, useTasks } from '../../lib/queries';
import { cardTasks, didTask, HOUSEHOLD, taskProgress, tasksFor, todayTasks, type TaskKind } from '../../lib/tasks';
import { UNASSIGNED } from '../../lib/color';
import type { Member, Task } from '../../lib/types';
import { Button, IconButton } from '../ui/Button';
import { Card } from '../ui/Card';
import TaskSection from './TaskSection';
import { useTicking } from './useTicking';
import s from './styles/Tasks.module.css';

const LABELS: [TaskKind, string][] = [
	['daily', 'Daily'],
	['reminder', 'Reminders'],
	['task', 'Tasks'],
];

/**
 * Today's "Your tasks": what's for today on the list of whoever's using this screen, then on the household's,
 * ticked off right there. Not there without either list, nor (the page leaves it out) on a locked screen.
 */
export default function YourTasks({
	today,
	members,
	onTasks,
	onAdd,
}: {
	today: string;
	members: Member[];
	/** To the Tasks page. */
	onTasks: () => void;
	/** A new task, for this person (or HOUSEHOLD). */
	onAdd: (owner: string) => void;
}) {
	const tasks = useTasks().data;
	const lists = useTaskLists().data;
	const { done, me, tick, by, dialog } = useTicking(members, today);
	// Sections opened or folded by hand; otherwise Daily folds once it's all done.
	const [folds, setFolds] = useState<Record<string, boolean>>({});
	if (!tasks || !lists) return null;
	const mine = me && lists.includes(me.id) ? me : null;
	const home = lists.includes(HOUSEHOLD);
	if (!mine && !home) return null;

	const p = mine && taskProgress(tasks, done, today, [mine]).get(mine.id);
	const sections = (owner: string, own: Task[], color: string) => {
		const { more, ...listed } = todayTasks(own, owner, today);
		const full = LABELS.filter(([kind]) => listed[kind].length > 0);
		return {
			any: full.length > 0 || more > 0,
			body: (
				<div className={s.yours} style={{ '--c': color } as CSSProperties}>
					{full.map(([kind, label]) => {
						const id = `${owner}:${kind}`;
						const all = kind === 'daily' && listed.daily.every((t) => didTask(done, t, owner, today));
						return (
							<TaskSection
								key={kind}
								label={label}
								tasks={listed[kind]}
								owner={owner}
								done={done}
								today={today}
								shut={folds[id] ?? all}
								onFold={(shut) => setFolds({ ...folds, [id]: shut })}
								onTick={(t, ticked) => tick(t, owner, ticked)}
								grownUp
								by={owner === HOUSEHOLD ? by : undefined}
							/>
						);
					})}
					{more > 0 && (
						<div>
							<Button variant="quiet" size="sm" onClick={onTasks}>
								{more} more on Tasks
							</Button>
						</div>
					)}
				</div>
			),
		};
	};
	const own = mine && sections(mine.id, cardTasks(tasks, mine), mine.color);
	const house = home ? sections(HOUSEHOLD, tasksFor(tasks, HOUSEHOLD), UNASSIGNED) : null;
	return (
		<Card
			title={mine ? 'Your tasks' : 'Household tasks'}
			action={
				<>
					<Button variant="link" size="sm" onClick={onTasks}>
						{p ? `${p.done} of ${p.due} today` : 'Tasks'}
					</Button>
					<IconButton size="sm" icon="+" label="Add a task" onClick={() => onAdd(mine ? mine.id : HOUSEHOLD)} />
				</>
			}
		>
			{!own?.any && !house?.any && <p className={s.nothing}>Nothing to do today</p>}
			{own?.any && own.body}
			{house?.any && (
				<>
					{mine && <h3 className={s.yoursHead}>Household</h3>}
					{house.body}
				</>
			)}
			{dialog}
		</Card>
	);
}
