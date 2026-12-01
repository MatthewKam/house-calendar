import { useEffect, useState, type ReactNode } from 'react';
import { dateOfKey } from '../../../../shared/dayPlans.ts';
import {
	MOST,
	REMIND_HOUR,
	UNITS,
	afterStart,
	beforeLabel,
	firstAhead,
	stillAhead,
	type Before,
	type ReminderInput,
	type SpecialReminder,
	type Unit,
} from '../../../../shared/specialReminders.ts';
import { dayKey, timeLabel } from '../../lib/dates';
import {
	useAuthStatus,
	useChangeSpecialReminders,
	useMembers,
	usePlansAccess,
	useSpecialReminders,
} from '../../lib/queries';
import type { CalEvent, ChecklistItem } from '../../lib/types';
import EventChecklist, { type EventList } from './EventChecklist';
import { MOST_ITEMS } from '../../../../shared/events.ts';
import { suggestIcon } from '../../lib/emoji';
import { newId } from '../../lib/queries';
import { useNow } from '../../lib/useNow';
import { usePush } from '../../lib/usePush';
import { Button } from '../ui/Button';
import { TimeInput } from '../ui/DateInput';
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
	/** On an event: its list. The reminders bring it, for you or another grown-up. */
	list?: ReactNode;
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
 * and what to do then ("Pick up a present"), as alerts on your phone (server/specialReminders.ts). Just
 * yours. An event's are one box with its list, which is what they say to do: each a time that brings
 * what's left on it, for you or another grown-up.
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

/** One in the form's list: a saved one, or a new event's not saved yet. */
type Listed = Pick<SpecialReminder, 'id' | 'before' | 'note'> & Partial<SpecialReminder>;

/** An evening before's time, for packing the bag. */
const PACK_TIME = '19:00';
const MORNING = `${String(REMIND_HOUR).padStart(2, '0')}:00`;
/** "1 day before, 7:00 PM". */
const whenLabel = (r: Listed) => `${beforeLabel(r.before)}${r.time ? `, ${clock(r.time)}` : ''}`;
/** "7:00 PM", from HH:MM. */
const clock = (time: string) => timeLabel(`2000-01-01T${time}`);

interface FormProps extends Omit<Props, 'planKey' | 'name'> {
	/** On one day (its key), rather than an event. */
	planKey?: string;
	mine: Listed[];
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
	const { mine, onAdd, onRemove, adding, error, onTyped, start, once, hint, list } = props;
	const event = !!list;
	// An event's form is open only while a time's being added.
	const [open, setOpen] = useState(!event);
	const now = useNow();
	const push = usePush();
	// Hours only for an event with a time.
	const units = UNITS.filter((u) => u !== 'hour' || !!start);
	// Just the once: it opens on one that's still to come, and with none left, all of it's disabled.
	const first = once ? firstAhead(props, now) : undefined;
	// An event's are open until it starts (an all-day one's, its day): a time can be picked.
	const over =
		once && (event ? (start ? Date.parse(start) <= now.getTime() : props.day < dayKey(now)) : first === undefined);
	const [onTheDay, setOnTheDay] = useState(first === null || (once && event && !first));
	const [amount, setAmount] = useState('1');
	const [pickedUnit, setUnit] = useState<Unit>(first?.unit ?? 'day');
	// Hours picked, then made all day.
	const unit = units.includes(pickedUnit) ? pickedUnit : 'day';
	const [note, setNote] = useState('');
	// The grown-ups it could be for: you first.
	const status = useAuthStatus().data;
	const me = status?.signedIn ? status.memberId : null;
	const members = useMembers().data ?? [];
	const others = event ? members.filter((m) => m.guardian && m.id !== me) : [];
	const [forId, setFor] = useState('');
	// The evening before, to get things ready, until a time's picked.
	const [pickedTime, setTime] = useState<string | null>(null);
	const hours = !onTheDay && unit === 'hour';
	const time = pickedTime ?? (event && !onTheDay ? PACK_TIME : MORNING);
	// 8 is what there is without one.
	const sendTime = hours || time === MORNING ? null : time;
	const nameOf = (id: string | null | undefined) =>
		id === me ? 'you' : (members.find((m) => m.id === id)?.name ?? 'someone');

	const n = Number(amount);
	const amountOk = onTheDay || (Number.isInteger(n) && n >= 1 && n <= MOST[unit]);
	const valid = amountOk && (hours || !!time);
	const before: Before | null = onTheDay || !valid ? null : { amount: n, unit };
	const late = valid && afterStart(before, props, sendTime);
	const ahead = valid && !late && (!once || stillAhead(before, props, now, sendTime));
	const input: ReminderInput = {
		before,
		note: note.trim() || null,
		time: sendTime,
		...(event ? { pack: true, forId: forId || null } : {}),
	};

	/** Opened on the evening before, else the day itself: by the event's day as it is now. */
	function openForm() {
		const dayBefore: Before = { amount: 1, unit: 'day' };
		setOnTheDay(once && !stillAhead(dayBefore, props, new Date(), PACK_TIME));
		setAmount('1');
		setUnit('day');
		setOpen(true);
	}
	function addIt() {
		if (over || !valid || !ahead || (once && !stillAhead(before, props, new Date(), sendTime))) return;
		onAdd(input, () => {
			setNote('');
			if (event) setOpen(false);
			setFor('');
			setTime(null);
		});
	}
	// Words typed but not added yet.
	const typed = !over && valid && ahead && (event ? open : note.trim()) ? JSON.stringify(input) : null;
	useEffect(() => onTyped?.(typed && JSON.parse(typed)), [typed]); // eslint-disable-line react-hooks/exhaustive-deps

	const form = (
		<>
			{!event && <p className={s.none}>{over ? overLabel(props, now) : hint}</p>}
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
				{!hours && (
					<div className={s.howLong}>
						<span className={s.when}>at</span>
						<TimeInput value={time} disabled={over} onChange={(e) => setTime(e.target.value)} aria-label="Time" />
					</div>
				)}
				{others.length > 0 && (
					<div className={s.howLong}>
						<span className={s.when}>for</span>
						<Select
							className={s.input}
							disabled={over}
							value={forId}
							onChange={(e) => setFor(e.target.value)}
							aria-label="Who it's for"
						>
							<option value="">You</option>
							{others.map((m) => (
								<option key={m.id} value={m.id}>
									{m.name}
								</option>
							))}
						</Select>
					</div>
				)}
			</div>
			{event ? (
				<div className={s.formActions}>
					<Button variant="quiet" onClick={() => setOpen(false)}>
						Cancel
					</Button>
					<Button variant="primary" onClick={addIt} disabled={!valid || !ahead || !!adding}>
						Add time
					</Button>
				</div>
			) : (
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
			)}
			{!over && !amountOk && (
				<p className={s.problem}>
					From 1 to {MOST[unit]} {unit}s before.
				</p>
			)}
			{!over && late && <p className={s.problem}>That's after it starts.</p>}
			{!over && valid && !late && !ahead && <p className={s.problem}>That time has already gone by.</p>}
			{forId && (
				<p className={s.none}>
					Comes as an alert on {nameOf(forId)}'s phone, if alerts are on there. The other grown-ups can see it.
				</p>
			)}
			{!over && !forId && push.state !== 'on' && push.state !== 'loading' && (
				<p className={s.none}>Reminders come as alerts: turn them on in Settings → Notifications on your phone.</p>
			)}
		</>
	);

	return (
		<section
			className={event ? s.section : `${s.section} ${s.box}`}
			aria-label={event ? 'Reminders' : 'Your reminders'}
		>
			{list ?? <h3 className={s.subhead}>Your reminders</h3>}
			{mine.length > 0 && (
				<ul className={s.reminders}>
					{mine.map((r) => (
						<li key={r.id}>
							<span className={s.what}>
								<span className={s.title}>{r.pack ? `⏰ ${whenLabel(r)}` : (r.note ?? 'Reminder')}</span>
								<span className={s.when}>
									{[r.pack ? r.note : whenLabel(r)].filter(Boolean).join('')}
									{r.memberId && r.setBy && ` · for ${nameOf(r.memberId)}, set by ${nameOf(r.setBy)}`}
								</span>
							</span>
							{(r.mine !== false || r.setBy === me) && (
								<button
									type="button"
									className={s.remove}
									aria-label={`Take off ${r.note ?? 'the reminder'}, ${beforeLabel(r.before).toLowerCase()}`}
									onClick={() => onRemove(r.id)}
								>
									×
								</button>
							)}
						</li>
					))}
				</ul>
			)}
			{event && !open && !over && (
				<div className={s.addTime}>
					<Button size="sm" icon="+" onClick={openForm}>
						{mine.length ? 'Another alert time' : 'Set an alert time'}
					</Button>
				</div>
			)}
			{open && !(event && over) && form}
			{error && <p className={s.problem}>{error}</p>}
		</section>
	);
}

const ITEMS_HINT = 'These alerts remind you about items for the event';

/**
 * An event's list, and the times it reminds you (or another grown-up) of it; just the list for anyone who
 * doesn't get reminders here (the wall, a kid's device).
 */
export function EventReminders({ event, list, locked }: { event: CalEvent; list: EventList; locked?: boolean }) {
	const access = usePlansAccess();
	if (event.busy) return null;
	const footnote = event.repeats ? 'The same every time it repeats. Ticks start fresh each time.' : undefined;
	if (!access.reminders) return <EventChecklist list={list} locked={locked} footnote={footnote} />;
	return (
		<Reminders
			planKey={event.planKey}
			name={event.title}
			day={event.allDay ? event.start : dayKey(new Date(event.start))}
			start={event.allDay ? undefined : event.start}
			once={!event.repeats}
			hint=""
			list={<EventChecklist list={list} locked={locked} hint={ITEMS_HINT} footnote={footnote} />}
		/>
	);
}

const newItem = ({ title, picture }: Pick<ChecklistItem, 'title' | 'picture'>): ChecklistItem => ({
	id: newId('new'),
	title,
	picture,
	done: false,
});

/** A new event's list and its reminders: what its form saves with it. */
export interface NewReminders {
	items: ChecklistItem[];
	reminders: ReminderInput[];
}

/**
 * A new event's list and reminders, kept in its form until it's saved (they go with it). `onChange` gets
 * what's been added, and what's being added still.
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
	onChange: (added: NewReminders) => void;
}) {
	const access = usePlansAccess();
	const [items, setItems] = useState<ChecklistItem[]>([]);
	const [words, setWords] = useState('');
	const [added, setAdded] = useState<Listed[]>([]);
	const [typed, setTyped] = useState<ReminderInput | null>(null);
	const status = useAuthStatus().data;
	const me = status?.signedIn ? status.memberId : null;
	// The day or time can change after one's added: hours need a time, and it still has to come.
	const now = useNow();
	const kept = added.filter((r) =>
		repeats ? !!start || r.before?.unit !== 'hour' : stillAhead(r.before, { day, start }, now, r.time),
	);
	const reminders = [
		...kept.map(({ before, note, time, pack, setBy, memberId }) => ({
			before,
			note,
			time,
			pack,
			forId: setBy ? memberId : null,
		})),
		...(typed ? [typed] : []),
	];
	const all = JSON.stringify({
		items:
			words && items.length < MOST_ITEMS
				? [...items, { id: 'new-typed', title: words, picture: suggestIcon(words), done: false }]
				: items,
		reminders,
	});
	useEffect(() => onChange(JSON.parse(all)), [all]); // eslint-disable-line react-hooks/exhaustive-deps
	const list = (
		<EventChecklist
			hint={access.reminders ? ITEMS_HINT : undefined}
			footnote={repeats ? 'The same every time it repeats.' : undefined}
			onTyped={setWords}
			list={{
				items,
				add: (more) => setItems((all) => [...all, ...more.map(newItem)]),
				change: (id, patch) => setItems((all) => all.map((x) => (x.id === id ? { ...x, ...patch } : x))),
				remove: (id) => setItems((all) => all.filter((x) => x.id !== id)),
			}}
		/>
	);
	if (!access.reminders) return list;
	return (
		<ReminderForm
			list={list}
			day={day}
			start={start}
			once={!repeats}
			hint=""
			mine={kept}
			onAdd={(r, done) => {
				setAdded([
					...added,
					{
						id: String(Math.random()),
						before: r.before,
						note: r.note ?? null,
						time: r.time ?? null,
						pack: !!r.pack,
						// For someone else: set by you.
						...(r.forId ? { memberId: r.forId, setBy: me } : {}),
					},
				]);
				done();
			}}
			onRemove={(id) => setAdded(added.filter((r) => r.id !== id))}
			onTyped={setTyped}
		/>
	);
}
