import type { DB } from './db.ts';
import { atLocal } from '../shared/prepTimes.ts';
import { addDayKey, dayIn } from '../shared/days.ts';

// Alerts on tasks (push.ts sends them): at the task's time (`alert`, HH:MM) by each phone's own clock, on every
// day it's due; a one-time task's on its due day. To whoever does it; a kid's and the household's to every
// grown-up; one for everyone to each grown-up with a list. Not once it's done.

/** An alert later than this isn't sent (the server was off): a repeating task's, and a one-time one's. */
const LATE = 60 * 60_000;
const LATE_ONCE = 12 * 60 * 60_000;

interface Row {
	id: string;
	title: string;
	member_id: string | null;
	name: string | null;
	days: string;
	due_by: string | null;
	once: number;
	household: number;
	alert: string;
	alert_set: string;
}

export interface TaskAlert {
	/** One per task, day and time: moving it sends it again. */
	key: string;
	taskId: string;
	title: string;
	body: string;
}

/**
 * The task alerts a grown-up's device (theirs, or no one's in particular) is due now. `waiting`: instead,
 * every one that has gone off and isn't done yet, for the badge (badges.ts): a repeating task's today, a
 * one-time one's from its due day on.
 */
export function taskAlertsDue(
	db: DB,
	d: { member_id: string | null; time_zone: string },
	now: Date,
	kids: Set<string>,
	waiting = false,
) {
	const t = now.getTime();
	const today = dayIn(d.time_zone)(now.toISOString());
	const rows = db
		.prepare(
			`SELECT t.id, t.title, t.member_id, m.name, t.days, t.due_by, t.once, t.household, t.alert, t.alert_set
      FROM tasks t LEFT JOIN members m ON m.id = t.member_id WHERE t.alert IS NOT NULL`,
		)
		.all() as Row[];
	const hasList = (owner: string | null) =>
		!!owner && !!db.prepare('SELECT 1 FROM task_lists WHERE owner = ?').get(owner);
	const out: TaskAlert[] = [];
	for (const r of rows) {
		const kid = !!r.member_id && kids.has(r.member_id);
		// Whose tick says it's done (the household's: anyone's); and whether it's this device's to hear about.
		const doer = r.household ? null : (r.member_id ?? d.member_id);
		if (r.household ? false : r.member_id ? !kid && r.member_id !== d.member_id : !hasList(d.member_id)) continue;
		const [hour, minute] = r.alert.split(':').map(Number);
		// Yesterday's too: one late at night can be sent after midnight.
		const days = !waiting
			? [today, addDayKey(today, -1)]
			: // A kid's one-time task is off their list after its day.
				r.once
				? r.due_by && r.due_by <= today && !(kid && r.due_by < today)
					? [r.due_by]
					: []
				: [today];
		for (const day of days) {
			if (r.once ? day !== r.due_by : !r.days.includes(String(new Date(`${day}T12:00:00Z`).getUTCDay()))) continue;
			const at = atLocal(day, hour, d.time_zone, minute);
			// Set after it would have gone off (a time earlier today): from its next day.
			if (at > t || at < Date.parse(r.alert_set)) continue;
			if (!waiting && t - at >= (r.once ? LATE_ONCE : LATE)) continue;
			const done = db
				.prepare(
					`SELECT 1 FROM task_done WHERE task_id = @id AND (@doer IS NULL OR member_id = @doer)
          AND (@once = 1 OR day = @day)`,
				)
				.get({ id: r.id, doer, once: r.once, day });
			if (done) continue;
			out.push({
				key: `task:${r.id}:${day}:${r.alert}`,
				taskId: r.id,
				title: r.title,
				body: r.household
					? 'Household'
					: kid
						? r.name!
						: !r.member_id
							? 'Everyone'
							: r.once
								? 'Reminder'
								: 'Daily task',
			});
		}
	}
	return out;
}
