import { useMemo, useState } from 'react';
import { fromDayKey, startOfWeek } from '../../lib/dates';
import { isKid } from '../../lib/people';
import { useAuthStatus, useSetTaskDone, useTasksDone } from '../../lib/queries';
import type { Member, Task } from '../../lib/types';
import { PickChip } from '../ui/NameChip';
import Sheet from '../ui/Sheet';
import sheet from '../ui/styles/Sheet.module.css';
import s from './styles/Tasks.module.css';

/**
 * Today's ticks, and ticking, for Tasks and Today's Your tasks: who's using this screen, and who to say did a
 * household task (asking, in `dialog`, when that isn't known).
 */
export function useTicking(members: Member[], today: string) {
	const thisWeek = useMemo(() => startOfWeek(fromDayKey(today)), [today]);
	const done = useTasksDone(thisWeek).data ?? [];
	const setDone = useSetTaskDone(thisWeek);
	const auth = useAuthStatus().data;
	const signedIn = auth?.signedIn ? auth : null;
	const grownUps = members.filter((m) => !isKid(m));
	// Who's using it: signed in on this device, or whose PIN unlocked it.
	const named = grownUps.filter((m) => m.name === signedIn?.unlockedBy);
	const me = grownUps.find((m) => m.id === signedIn?.memberId) ?? (named.length === 1 ? named[0] : undefined);
	// A household task is being ticked by someone not known yet: who, then go on.
	const [asking, setAsking] = useState<{ then: (memberId: string) => void } | null>(null);
	function who(ticked: boolean, then: (memberId: string) => void) {
		// Unticking is anyone's, so it doesn't matter whose.
		const known = me ?? (ticked || grownUps.length === 1 ? grownUps[0] : undefined);
		if (known) then(known.id);
		else setAsking({ then });
	}
	/** Ticks a task on someone's list today, or unticks it. */
	function tick(task: Task, owner: string, ticked: boolean) {
		const go = (memberId: string) => setDone.mutate({ taskId: task.id, memberId, day: today, done: !ticked });
		if (task.household) who(ticked, go);
		else go(owner);
	}
	/** Who ticked a task today, by name. */
	const by = (t: Task) =>
		members.find((m) => m.id === done.find((d) => d.taskId === t.id && d.day === today)?.memberId)?.name;
	const dialog = asking && (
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
	);
	return { done, me, grownUps, who, tick, by, dialog };
}
