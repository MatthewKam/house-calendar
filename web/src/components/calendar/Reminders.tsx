import { useEffect, useState } from 'react';
import { dateOfKey } from '../../../../shared/dayPlans.ts';
import {
	MOST,
	UNITS,
	beforeLabel,
	firstAhead,
	stillAhead,
	type Before,
	type ReminderInput,
	type Unit,
} from '../../../../shared/specialReminders.ts';
import { dayKey } from '../../lib/dates';
import { useChangeSpecialReminders, usePlansAccess, useSpecialReminders } from '../../lib/queries';
import type { CalEvent } from '../../lib/types';
import { useNow } from '../../lib/useNow';
import { usePush } from '../../lib/usePush';
import { Button } from '../ui/Button';
import { Select } from '../ui/Field';
import { Segmented } from '../ui/Segmented';
import s from './styles/DayPlans.module.css';

interface Props {
	planKey: string;
	/** What it's on ("Mom's birthday", "Saturday, December 12", "Jiu jitsu"). */
	name: string;
	/** The day it's on (YYYY-MM-DD), and an event's start when it has a time (hours before then). */
	day: string;
	start?: string;
	/** Just the once (not every year or every repeat): only times still to come. */
	once: boolean;
	/** How often ("Every year, just for you."). */
	hint: string;
}

/** Why nothing more can be added to a one-off day or event. */
function overLabel({ day, start, planKey }: Pick<FormProps, 'day' | 'start' | 'planKey'>, now: Date) {
	const what = planKey && dateOfKey(planKey) ? 'day' : 'event';
	if (day < dayKey(now)) return `This ${what} has passed.`;
	if (!start) return "Today's reminder time has passed.";
	return Date.parse(start) <= now.getTime() ? 'This event has started.' : "It's too close for a reminder now.";
}

/**
 * Your reminders on a day or an event: on the day, or a number of hours, days, weeks or months before,
 * and what to do then ("Pick up a present"). Just yours, as alerts on your phone (server/specialReminders.ts).
 */
export default function Reminders(props: Props) {
	const { planKey, name } = props;
	const mine = (useSpecialReminders().data ?? []).filter((r) => r.key === planKey);
	const { add, remove } = useChangeSpecialReminders();
	return (
		<ReminderForm
			{...props}
			mine={mine}
			onAdd={(r, done) => add.mutate({ key: planKey, name, ...r }, { onSuccess: done })}
			onRemove={(id) => remove.mutate(id)}
			adding={add.isPending}
			error={(add.error ?? remove.error)?.message}
		/>
	);
}

interface FormProps extends Omit<Props, 'planKey' | 'name'> {
	/** On one day (its key), rather than an event. */
	planKey?: string;
	mine: { id: string; before: Before | null; note: string | null }[];
	/** `done` once it's added (the words are cleared then). */
	onAdd: (r: ReminderInput, done: () => void) => void;
	onRemove: (id: string) => void;
	adding?: boolean;
	error?: string;
	/** Told what's typed but not added yet (null: nothing that could be). */
	onTyped?: (r: ReminderInput | null) => void;
}

/** The reminders there are, each with ×, and the form to add one. */
function ReminderForm(props: FormProps) {
	const { mine, onAdd, onRemove, adding, error, onTyped, start, once, hint } = props;
	const now = useNow();
	const push = usePush();
	// Hours only for an event with a time.
	const units = UNITS.filter((u) => u !== 'hour' || !!start);
	// Just the once: it opens on one that's still to come, and with none left, all of it's disabled.
	const first = once ? firstAhead(props, now) : undefined;
	const over = once && first === undefined;
	const [onTheDay, setOnTheDay] = useState(first === null);
	const [amount, setAmount] = useState('1');
	const [pickedUnit, setUnit] = useState<Unit>(first?.unit ?? 'day');
	// Hours picked, then made all day.
	const unit = units.includes(pickedUnit) ? pickedUnit : 'day';
	const [note, setNote] = useState('');

	const n = Number(amount);
	const valid = onTheDay || (Number.isInteger(n) && n >= 1 && n <= MOST[unit]);
	const before: Before | null = onTheDay || !valid ? null : { amount: n, unit };
	const ahead = valid && (!once || stillAhead(before, props, now));

	function addIt() {
		if (over || !valid || !ahead || (once && !stillAhead(before, props, new Date()))) return;
		onAdd({ before, note: note.trim() || null }, () => setNote(''));
	}
	// Words typed but not added yet.
	const typed = !over && valid && ahead && note.trim() ? JSON.stringify({ before, note: note.trim() }) : null;
	useEffect(() => onTyped?.(typed && JSON.parse(typed)), [typed]); // eslint-disable-line react-hooks/exhaustive-deps

	return (
		<section className={s.section} aria-label="Your reminders">
			<h3 className={s.subhead}>Your reminders</h3>
			{mine.length > 0 && (
				<ul className={s.reminders}>
					{mine.map((r) => (
						<li key={r.id}>
							<span className={s.what}>
								<span className={s.title}>{r.note ?? 'Reminder'}</span>
								<span className={s.when}>{beforeLabel(r.before)}</span>
							</span>
							<button
								type="button"
								className={s.remove}
								aria-label={`Take off ${r.note ?? 'the reminder'}, ${beforeLabel(r.before).toLowerCase()}`}
								onClick={() => onRemove(r.id)}
							>
								×
							</button>
						</li>
					))}
				</ul>
			)}
			<p className={s.none}>{over ? overLabel(props, now) : hint}</p>
			<div className={s.whenRow}>
				<Segmented
					className={s.whenBar}
					disabled={over}
					label="When"
					value={onTheDay ? 'day' : 'before'}
					onChange={(id) => setOnTheDay(id === 'day')}
					options={[
						{ id: 'day', label: 'On the day' },
						{ id: 'before', label: 'Before' },
					]}
				/>
				{!onTheDay && (
					<div className={s.howLong}>
						<input
							className={`${s.input} ${s.amount}`}
							disabled={over}
							type="number"
							inputMode="numeric"
							min={1}
							max={MOST[unit]}
							value={amount}
							onChange={(e) => setAmount(e.target.value)}
							aria-label="How many"
						/>
						<Select
							disabled={over}
							className={s.input}
							value={unit}
							onChange={(e) => setUnit(e.target.value as Unit)}
							aria-label="Hours, days, weeks or months"
						>
							{units.map((u) => (
								<option key={u} value={u}>
									{n === 1 ? u : `${u}s`}
								</option>
							))}
						</Select>
						<span className={s.when}>before</span>
					</div>
				)}
			</div>
			<div className={s.addRow}>
				<input
					className={s.input}
					value={note}
					disabled={over}
					onChange={(e) => setNote(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === 'Enter') {
							e.preventDefault();
							addIt();
						}
					}}
					maxLength={200}
					placeholder="What to do then? (Pick up a present)"
					aria-label="What to do then"
				/>
				<Button variant="primary" className={s.add} onClick={addIt} disabled={over || !valid || !ahead || !!adding}>
					Add
				</Button>
			</div>
			{!over && !valid && (
				<p className={s.problem}>
					From 1 to {MOST[unit]} {unit}s before.
				</p>
			)}
			{!over && valid && !ahead && <p className={s.problem}>That time has already gone by.</p>}
			{error && <p className={s.problem}>{error}</p>}
			{!over && push.state !== 'on' && push.state !== 'loading' && (
				<p className={s.none}>Reminders come as alerts: turn them on in Settings → Notifications on your phone.</p>
			)}
		</section>
	);
}

/** Your reminders on an event (every time it repeats), for a guardian on their own device. */
export function EventReminders({ event }: { event: CalEvent }) {
	const access = usePlansAccess();
	if (!access.reminders || event.busy) return null;
	return (
		<Reminders
			planKey={event.planKey}
			name={event.title}
			day={event.allDay ? event.start : dayKey(new Date(event.start))}
			start={event.allDay ? undefined : event.start}
			once={!event.repeats}
			hint={event.repeats ? 'Every time it repeats, just for you.' : 'Just for you.'}
		/>
	);
}

/**
 * A new event's reminders, kept in its form until it's saved (they go with it). `onChange` gets the ones
 * added, and one typed but not added yet.
 */
export function NewEventReminders({
	day,
	start,
	repeats,
	onChange,
}: {
	day: string;
	start?: string;
	/** It repeats: a time gone by still comes round. */
	repeats: boolean;
	onChange: (reminders: ReminderInput[]) => void;
}) {
	const access = usePlansAccess();
	const [added, setAdded] = useState<{ id: string; before: Before | null; note: string | null }[]>([]);
	const [typed, setTyped] = useState<ReminderInput | null>(null);
	// The day or time can change after one's added: hours need a time, and it still has to come.
	const now = useNow();
	const kept = added.filter((r) =>
		repeats ? !!start || r.before?.unit !== 'hour' : stillAhead(r.before, { day, start }, now),
	);
	const all = JSON.stringify([...kept.map(({ before, note }) => ({ before, note })), ...(typed ? [typed] : [])]);
	useEffect(() => onChange(JSON.parse(all)), [all]); // eslint-disable-line react-hooks/exhaustive-deps
	if (!access.reminders) return null;
	return (
		<ReminderForm
			day={day}
			start={start}
			once={!repeats}
			hint={repeats ? 'Every time it repeats, just for you.' : 'Just for you.'}
			mine={kept}
			onAdd={(r, done) => {
				setAdded([...added, { id: String(Math.random()), before: r.before, note: r.note ?? null }]);
				done();
			}}
			onRemove={(id) => setAdded(added.filter((r) => r.id !== id))}
			onTyped={setTyped}
		/>
	);
}
