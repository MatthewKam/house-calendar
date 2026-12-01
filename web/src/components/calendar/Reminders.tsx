import { useEffect, useRef, useState } from 'react';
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
import EventChecklist, { useOnLeave, type EventList } from './EventChecklist';
import { MOST_ITEMS } from '../../../../shared/events.ts';
import { suggestIcon } from '../../lib/emoji';
import { newId } from '../../lib/queries';
import { useNow } from '../../lib/useNow';
import { usePush } from '../../lib/usePush';
import { Button } from '../ui/Button';
import { TimeInput } from '../ui/DateInput';
import { Input, Select } from '../ui/Field';
import { Segmented } from '../ui/Segmented';
import s from './styles/DayPlans.module.css';

/** The day or event a reminder's on. */
interface On {
	/** On one day (its key), rather than an event. */
	planKey?: string;
	/** The day it's on (YYYY-MM-DD), and an event's start when it has a time (hours before then). */
	day: string;
	start?: string;
	/** Just the once (not every year or every repeat): only times still to come. */
	once: boolean;
}

interface Props extends On {
	planKey: string;
	/** What it's on ("Mom's birthday", "Saturday, December 12"). */
	name: string;
	/** How often ("Every year, just for you."). */
	hint: string;
}

/** Why nothing more can be added to a one-off day or event. */
function overLabel({ day, start, planKey }: On, now: Date) {
	const what = planKey && dateOfKey(planKey) ? 'day' : 'event';
	if (day < dayKey(now)) return `This ${what} has passed.`;
	if (!start) return "Today's reminder time has passed.";
	return Date.parse(start) <= now.getTime() ? 'This event has started.' : "It's too close for a reminder now.";
}

/** One that's saved, or a new event's not saved yet. */
type Listed = Pick<SpecialReminder, 'id' | 'before' | 'note'> & Partial<SpecialReminder>;

/** An evening before's time, for getting things ready. */
const PACK_TIME = '19:00';
const MORNING = `${String(REMIND_HOUR).padStart(2, '0')}:00`;
/** "1 day before, 7:00 PM". */
const whenLabel = (r: Listed) => `${beforeLabel(r.before)}${r.time ? `, ${clock(r.time)}` : ''}`;
/** "7:00 PM", from HH:MM. */
const clock = (time: string) => timeLabel(`2000-01-01T${time}`);

/** Whether an event's begun (an all-day one: its day's past), and won't come round again. */
const eventOver = ({ day, start, once }: On, now: Date) =>
	once && (start ? Date.parse(start) <= now.getTime() : day < dayKey(now));

/** Who's looking, and what to call anyone. */
function usePeople() {
	const status = useAuthStatus().data;
	const me = status?.signedIn ? status.memberId : null;
	const members = useMembers().data ?? [];
	return {
		me,
		others: members.filter((m) => m.guardian && m.id !== me),
		nameOf: (id: string | null | undefined) =>
			id === me ? 'you' : (members.find((m) => m.id === id)?.name ?? 'someone'),
	};
}

/**
 * Picking when a reminder comes: on the day, or so long before, and at what time. For a thing on an event's
 * list (`event`) it starts on the evening before and can be for another grown-up.
 */
function useWhen(on: On, event: boolean) {
	const { start, once } = on;
	const now = useNow();
	const push = usePush();
	const { others, nameOf } = usePeople();
	// Hours only for an event with a time.
	const units = UNITS.filter((u) => u !== 'hour' || !!start);
	// Just the once: it opens on one that's still to come, and with none left, all of it's disabled.
	const first = once ? firstAhead(on, now) : undefined;
	const over = event ? eventOver(on, now) : once && first === undefined;
	const evening: Before = { amount: 1, unit: 'day' };
	const [onTheDay, setOnTheDay] = useState(event ? once && !stillAhead(evening, on, now, PACK_TIME) : first === null);
	const [amount, setAmount] = useState('1');
	const [pickedUnit, setUnit] = useState<Unit>((!event && first?.unit) || 'day');
	// Hours picked, then made all day.
	const unit = units.includes(pickedUnit) ? pickedUnit : 'day';
	const [forId, setFor] = useState('');
	const [pickedTime, setTime] = useState<string | null>(null);
	const [touched, setTouched] = useState(false);
	const hours = !onTheDay && unit === 'hour';
	const time = pickedTime ?? (event && !onTheDay ? PACK_TIME : MORNING);
	// 8 is what there is without one.
	const sendTime = hours || time === MORNING ? null : time;

	const n = Number(amount);
	const amountOk = onTheDay || (Number.isInteger(n) && n >= 1 && n <= MOST[unit]);
	const valid = amountOk && (hours || !!time);
	const before: Before | null = onTheDay || !valid ? null : { amount: n, unit };
	const late = valid && afterStart(before, on, sendTime);
	const ahead = valid && !late && (!once || stillAhead(before, on, now, sendTime));
	const set =
		<T,>(to: (v: T) => void) =>
		(v: T) => {
			setTouched(true);
			to(v);
		};

	const fields = (
		<div className={s.whenRow}>
			<Segmented
				className={s.whenBar}
				disabled={over}
				label="When"
				value={onTheDay ? 'day' : 'before'}
				onChange={(id) => set(setOnTheDay)(id === 'day')}
				options={[
					{ id: 'day', label: 'On the day' },
					{ id: 'before', label: 'Before' },
				]}
			/>
			{!onTheDay && (
				<div className={s.howLong}>
					<Input
						className={s.amount}
						disabled={over}
						type="number"
						inputMode="numeric"
						min={1}
						max={MOST[unit]}
						value={amount}
						onChange={(e) => set(setAmount)(e.target.value)}
						onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
						aria-label="How many"
					/>
					<Select
						disabled={over}
						className={s.input}
						value={unit}
						onChange={(e) => set(setUnit)(e.target.value as Unit)}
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
					<TimeInput value={time} disabled={over} onChange={(e) => set(setTime)(e.target.value)} aria-label="Time" />
				</div>
			)}
			{event && others.length > 0 && (
				<div className={s.howLong}>
					<span className={s.when}>for</span>
					<Select
						className={s.input}
						disabled={over}
						value={forId}
						onChange={(e) => set(setFor)(e.target.value)}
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
	);
	const problems = (
		<>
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
	return {
		over,
		touched,
		/** As of now: it could have gone by since. */
		ready: () => !over && valid && ahead && (!once || stillAhead(before, on, new Date(), sendTime)),
		input: { before, time: sendTime, ...(event ? { pack: true, forId: forId || null } : {}) } satisfies ReminderInput,
		fields,
		problems,
	};
}

/**
 * Your reminders on a day: on the day, or a number of days, weeks or months before, and what to do then
 * ("Pick up a present"), as alerts on your phone (server/specialReminders.ts). Just yours. (An event's are
 * of the things on its list: EventReminders.)
 */
export default function Reminders(props: Props) {
	const { planKey, name, hint } = props;
	const mine = (useSpecialReminders().data ?? []).filter((r) => r.key === planKey);
	const { add, remove } = useChangeSpecialReminders();
	const now = useNow();
	const when = useWhen(props, false);
	const [note, setNote] = useState('');
	const addIt = () =>
		when.ready() &&
		add.mutate({ key: planKey, name, ...when.input, note: note.trim() || null }, { onSuccess: () => setNote('') });
	return (
		<section className={`${s.section} ${s.box}`} aria-label="Your reminders">
			<h3 className={s.subhead}>Your reminders</h3>
			<Times times={mine} onRemove={(id) => remove.mutate(id)} />
			<p className={s.none}>{when.over ? overLabel(props, now) : hint}</p>
			{when.fields}
			<div className={s.addRow}>
				<Input
					className={s.input}
					value={note}
					disabled={when.over}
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
				<Button variant="primary" className={s.add} onClick={addIt} disabled={!when.ready() || add.isPending}>
					Add
				</Button>
			</div>
			{when.problems}
			{(add.error ?? remove.error) && <p className={s.problem}>{(add.error ?? remove.error)!.message}</p>}
		</section>
	);
}

/** The reminders there are, each with ×. On a list or a thing on it (pack), by when; on a day, by what to do. */
function Times({ times, onRemove }: { times: Listed[]; onRemove: (id: string) => void }) {
	const { me, nameOf } = usePeople();
	if (!times.length) return null;
	return (
		<ul className={s.reminders}>
			{times.map((r) => (
				<li key={r.id}>
					<span className={s.what}>
						<span className={s.title}>
							{r.pack ? `${whenLabel(r)}${r.itemId ? '' : ' · the whole list'}` : (r.note ?? 'Reminder')}
						</span>
						<span className={s.when}>
							{[
								r.pack ? r.note : whenLabel(r),
								r.memberId && r.setBy && `for ${nameOf(r.memberId)}, set by ${nameOf(r.setBy)}`,
							]
								.filter(Boolean)
								.join(' · ')}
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
	);
}

/** A thing's clock, opened: its times, and one to set. One that's been changed is set by closing too. */
function ItemClock({
	on,
	times,
	onAdd,
	onRemove,
	onTyped,
	onDone,
}: {
	on: On;
	times: Listed[];
	onAdd: (r: ReminderInput) => void;
	onRemove: (id: string) => void;
	/** A new event's form: told of one changed and not set yet, to save it too. */
	onTyped?: (r: ReminderInput | null) => void;
	onDone: () => void;
}) {
	const when = useWhen(on, true);
	const settled = useRef(false);
	const set = () => {
		if (settled.current || !when.ready()) return;
		settled.current = true;
		onTyped?.(null);
		onAdd(when.input);
	};
	useOnLeave(() => {
		if (when.touched) set();
	});
	const typed = when.touched && when.ready() ? JSON.stringify(when.input) : null;
	useEffect(() => onTyped?.(typed && JSON.parse(typed)), [typed]); // eslint-disable-line react-hooks/exhaustive-deps
	return (
		<div className={s.clock}>
			<Times times={times} onRemove={onRemove} />
			{!when.over && (
				<>
					{when.fields}
					{when.problems}
				</>
			)}
			<div className={s.formActions}>
				<Button
					variant="quiet"
					onClick={() => {
						settled.current = true;
						onTyped?.(null);
						onDone();
					}}
				>
					{when.over ? 'Close' : 'Cancel'}
				</Button>
				{!when.over && (
					<Button
						variant="primary"
						disabled={!when.ready()}
						onClick={() => {
							set();
							onDone();
						}}
					>
						{times.length ? 'Add alert' : 'Set alert'}
					</Button>
				)}
			</div>
		</div>
	);
}

const ITEMS_HINT = 'These alerts remind you about items for the event';

/** "Alert 1 day before, 7:00 PM", and who for when that's not just you. */
function useTimeWords() {
	const { me, nameOf } = usePeople();
	return (r: Listed) =>
		`Alert ${whenLabel(r).replace(/^On/, 'on')}${
			r.memberId && r.setBy ? (r.memberId === me ? ` · set by ${nameOf(r.setBy)}` : ` · for ${nameOf(r.memberId)}`) : ''
		}`;
}

/**
 * An event's list, and each thing's clock: when it reminds you (or another grown-up) of it. Just the list for
 * anyone who doesn't get reminders here (the wall, a kid's device).
 */
export function EventReminders({ event, list, locked }: { event: CalEvent; list: EventList; locked?: boolean }) {
	const access = usePlansAccess();
	const all = useSpecialReminders(access.reminders).data ?? [];
	const { add, remove } = useChangeSpecialReminders();
	const now = useNow();
	const words = useTimeWords();
	if (event.busy) return null;
	const footnote = event.repeats ? 'The same every time it repeats. Ticks start fresh each time.' : undefined;
	if (!access.reminders) return <EventChecklist list={list} locked={locked} footnote={footnote} />;
	const on: On = {
		day: event.allDay ? event.start : dayKey(new Date(event.start)),
		start: event.allDay ? undefined : event.start,
		once: !event.repeats,
	};
	const here = all.filter((r) => r.key === event.planKey);
	const timesOf = (id: string) => here.filter((r) => r.itemId === id);
	// Not of one thing: of the whole list (set when it was empty), or with words of its own (from before).
	const whole = here.filter((r) => !r.itemId);
	const error = add.error ?? remove.error;
	return (
		<section className={s.section} aria-label="Reminders">
			<EventChecklist
				list={list}
				locked={locked}
				hint={ITEMS_HINT}
				footnote={footnote}
				clocks={{
					over: eventOver(on, now),
					times: (id) => timesOf(id).map(words),
					open: (item, onDone) => (
						<ItemClock
							key={item.id}
							on={on}
							times={timesOf(item.id)}
							onAdd={(r) => add.mutate({ key: event.planKey, name: event.title, ...r, itemId: item.id })}
							onRemove={(id) => remove.mutate(id)}
							onDone={onDone}
						/>
					),
				}}
			/>
			<Times times={whole} onRemove={(id) => remove.mutate(id)} />
			{error && <p className={s.problem}>{error.message}</p>}
		</section>
	);
}

const newItem = ({ title, picture }: Pick<ChecklistItem, 'title' | 'picture'>): ChecklistItem => ({
	id: newId('new'),
	title,
	picture,
	done: false,
});

/** A thing on a new event's list, and when to be reminded of it. */
export interface NewReminder {
	title: string;
	picture: string | null;
	remind: ReminderInput[];
}

/**
 * A new event's list and each thing's times, kept in its form until it's saved (they go with it). `onChange`
 * gets what's been added, and what's being added still.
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
	onChange: (added: NewReminder[]) => void;
}) {
	const access = usePlansAccess();
	const [items, setItems] = useState<ChecklistItem[]>([]);
	const [typed, setTyped] = useState('');
	const [added, setAdded] = useState<(Listed & { itemId: string; input: ReminderInput })[]>([]);
	const [setting, setSetting] = useState<{ itemId: string; input: ReminderInput } | null>(null);
	const { me } = usePeople();
	const words = useTimeWords();
	// The day or time can change after one's added: hours need a time, and it still has to come.
	const now = useNow();
	const on: On = { day, start, once: !repeats };
	const kept = added.filter(
		(r) => (!!start || r.before?.unit !== 'hour') && (repeats || stillAhead(r.before, on, now, r.time)),
	);
	const timesOf = (id: string) => kept.filter((r) => r.itemId === id);
	const all = JSON.stringify([
		...items.map(({ id, title, picture }) => ({
			title,
			picture,
			remind: [...timesOf(id).map((r) => r.input), ...(setting?.itemId === id ? [setting.input] : [])],
		})),
		...(typed && items.length < MOST_ITEMS ? [{ title: typed, picture: suggestIcon(typed), remind: [] }] : []),
	] satisfies NewReminder[]);
	useEffect(() => onChange(JSON.parse(all)), [all]); // eslint-disable-line react-hooks/exhaustive-deps
	return (
		<EventChecklist
			hint={access.reminders ? ITEMS_HINT : undefined}
			footnote={repeats ? 'The same every time it repeats.' : undefined}
			onTyped={setTyped}
			list={{
				items,
				add: (more) => setItems((was) => [...was, ...more.map(newItem)]),
				change: (id, patch) => setItems((was) => was.map((x) => (x.id === id ? { ...x, ...patch } : x))),
				remove: (id) => setItems((was) => was.filter((x) => x.id !== id)),
			}}
			clocks={
				access.reminders
					? {
							over: eventOver(on, now),
							times: (id) => timesOf(id).map(words),
							open: (item, onDone) => (
								<ItemClock
									key={item.id}
									on={on}
									times={timesOf(item.id)}
									onAdd={(input) =>
										setAdded((was) => [
											...was,
											{
												id: newId('new'),
												itemId: item.id,
												input,
												before: input.before,
												note: null,
												time: input.time ?? null,
												pack: true,
												// For someone else: set by you.
												...(input.forId ? { memberId: input.forId, setBy: me, mine: false } : {}),
											},
										])
									}
									onRemove={(id) => setAdded((was) => was.filter((r) => r.id !== id))}
									onTyped={(input) => setSetting(input && { itemId: item.id, input })}
									onDone={onDone}
								/>
							),
						}
					: undefined
			}
		/>
	);
}
