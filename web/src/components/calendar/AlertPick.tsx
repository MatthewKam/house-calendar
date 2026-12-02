import { useEffect, useRef, useState } from 'react';
import {
	ALERTS_FULL,
	ALL_DAY_ALERTS,
	DAY_MINUTES,
	MOST_ALERTS,
	MOST_MINUTES,
	TIMED_ALERTS,
	alertLabel,
	inUnits,
	wholeDays,
} from '../../../../shared/eventAlerts.ts';
import { Button } from '../ui/Button';
import { Input, Select } from '../ui/Field';
import { useOnLeave } from './EventChecklist';
import s from './styles/EventDialog.module.css';

const UNIT = { minute: 1, hour: 60, day: DAY_MINUTES, week: 7 * DAY_MINUTES };
type Unit = keyof typeof UNIT;

/** One alert's row; null: none picked yet. */
interface Row {
	id: number;
	minutes: number | null;
}

/** The alerts in some rows, each once. */
const picked = (rows: Row[]) => [...new Set(rows.flatMap((r) => (r.minutes === null ? [] : [r.minutes])))];

/**
 * Your alerts on an event: none, at its time, or so long before (a number of your own under Custom), and + to
 * add another. All day, they're by the day, at 8 in the morning.
 */
export default function AlertPick({
	first,
	onChange,
	onSettle,
	allDay,
	disabled,
}: {
	/** What there is as it opens, minutes before. */
	first: number[];
	/** At every change, with what there was as it opened (the form, which saves them itself). */
	onChange?: (from: number[], to: number[]) => void;
	/** Once a change is made, not while a number's being typed, with what it last was. */
	onSettle?: (from: number[], to: number[]) => void;
	allDay: boolean;
	disabled?: boolean;
}) {
	const nextId = useRef(first.length + 1);
	const [opened] = useState(first);
	const [rows, setRows] = useState<Row[]>(() =>
		first.length ? first.map((minutes, id) => ({ id, minutes })) : [{ id: 0, minutes: null }],
	);
	const [justAdded, setJustAdded] = useState<number | null>(null);
	const settled = useRef(first);
	const settle = (list = rows) => {
		const to = picked(list);
		if (onSettle && to.join() !== settled.current.join()) onSettle(settled.current, to);
		settled.current = to;
	};
	useOnLeave(() => settle());

	const shown = (m: number | null) => (m !== null && allDay ? wholeDays(m) : m);
	// All day, ones within the same day are one.
	const visible = rows.filter(
		(r, i) => r.minutes === null || rows.findIndex((x) => shown(x.minutes) === shown(r.minutes)) === i,
	);
	const set = (row: Row, minutes: number | null, typing: boolean) => {
		// With it, any it stood for.
		let next = rows.filter((r) => r.id === row.id || r.minutes === null || shown(r.minutes) !== shown(row.minutes));
		next = next.map((r) => (r.id === row.id ? { ...r, minutes } : r));
		// None: gone, unless it's the only one.
		if (minutes === null && !typing && next.length > 1) next = next.filter((r) => r.id !== row.id);
		setRows(next);
		onChange?.(opened, picked(next));
		if (!typing) settle(next);
	};
	const empty = visible.find((r) => r.minutes === null);
	const add = () => {
		// One's waiting to be picked already.
		if (empty) return setJustAdded(empty.id);
		const id = nextId.current++;
		setRows([...rows, { id, minutes: null }]);
		setJustAdded(id);
	};
	return (
		<>
			<div className={s.sectionStart}>
				<h3 className={s.sectionTitle}>Alerts</h3>
				<p className={s.sectionHint}>These alerts remind you about the event</p>
			</div>
			{visible.map((r) => (
				<AlertRow
					key={r.id}
					value={shown(r.minutes)}
					taken={visible.flatMap((x) => (x.id === r.id || x.minutes === null ? [] : [shown(x.minutes)!]))}
					onPick={(m) => set(r, m, false)}
					onType={(m) => set(r, m, true)}
					onLeave={() => settle()}
					focus={justAdded === r.id}
					onFocused={() => setJustAdded(null)}
					allDay={allDay}
					disabled={disabled}
				/>
			))}
			{!disabled &&
				(visible.length >= MOST_ALERTS ? (
					<p className={s.sectionHint}>{ALERTS_FULL}</p>
				) : (
					<Button variant="link" icon="+" className={s.addAlert} onClick={add}>
						Add an alert
					</Button>
				))}
		</>
	);
}

function AlertRow({
	value,
	taken,
	onPick,
	onType,
	onLeave,
	focus,
	onFocused,
	allDay,
	disabled,
}: {
	value: number | null;
	/** The other rows', not to pick twice. */
	taken: number[];
	onPick: (minutes: number | null) => void;
	/** A custom number, as it's typed. */
	onType: (minutes: number | null) => void;
	onLeave: () => void;
	/** Just added: it's the one to pick. */
	focus: boolean;
	onFocused: () => void;
	allDay: boolean;
	disabled?: boolean;
}) {
	const select = useRef<HTMLSelectElement>(null);
	useEffect(() => {
		if (!focus) return;
		select.current?.focus();
		try {
			select.current?.showPicker?.();
		} catch {
			// Only when the browser lets it; it's focused either way.
		}
		onFocused();
	}, [focus, onFocused]);
	const choices = (allDay ? ALL_DAY_ALERTS : TIMED_ALERTS).filter((m) => !taken.includes(m));
	const [custom, setCustom] = useState(false);
	const before = useRef(value);
	const [unit, setUnit] = useState<Unit>('minute');
	const [amount, setAmount] = useState('');
	const units = (Object.keys(UNIT) as Unit[]).filter((u) => !allDay || UNIT[u] >= DAY_MINUTES);
	const unitNow = units.includes(unit) ? unit : 'day';
	const most = Math.floor(MOST_MINUTES / UNIT[unitNow]);
	const n = Number(amount);
	const ok = Number.isInteger(n) && n >= 1 && n <= most;
	const twice = ok && taken.includes(n * UNIT[unitNow]);
	const set = (a: string, u: Unit) => {
		setAmount(a);
		setUnit(u);
		const x = Number(a);
		const m = x * UNIT[u];
		const good = Number.isInteger(x) && x >= 1 && m <= MOST_MINUTES && !taken.includes(m);
		// Half typed, or not one it can be: what it was before, not the last that happened to be one.
		onType(good ? m : before.current);
	};
	return (
		<>
			<div className={s.pickRow}>
				<span className={s.whenLabel}>Alert</span>
				<Select
					ref={select}
					aria-label="Alert"
					disabled={disabled}
					value={custom ? 'custom' : (value ?? 'none')}
					onChange={(e) => {
						const v = e.target.value;
						setCustom(v === 'custom');
						if (v !== 'custom') return onPick(v === 'none' ? null : Number(v));
						before.current = value;
						// Starting from what's picked, or a day (all day) or 15 minutes before.
						const from = inUnits(value || (allDay ? DAY_MINUTES : 15));
						set(String(from.amount), from.unit);
					}}
					onBlur={onLeave}
				>
					<option value="none">None</option>
					{choices.map((m) => (
						<option key={m} value={m}>
							{alertLabel(m, allDay)}
						</option>
					))}
					{/* A custom one set before. */}
					{!custom && value !== null && !choices.includes(value) && (
						<option value={value}>{alertLabel(value, allDay)}</option>
					)}
					<option value="custom">Custom…</option>
				</Select>
			</div>
			{custom && (
				<div className={s.pickCustom}>
					<Input
						type="number"
						inputMode="numeric"
						min={1}
						max={most}
						aria-label="How many"
						disabled={disabled}
						value={amount}
						onFocus={() => (before.current = value)}
						onChange={(e) => set(e.target.value, unitNow)}
						onBlur={onLeave}
						onKeyDown={(e) => e.key === 'Enter' && onLeave()}
					/>
					<Select
						aria-label="Minutes, hours, days or weeks"
						disabled={disabled}
						value={unitNow}
						onChange={(e) => set(amount, e.target.value as Unit)}
						onBlur={onLeave}
					>
						{units.map((u) => (
							<option key={u} value={u}>
								{n === 1 ? u : `${u}s`}
							</option>
						))}
					</Select>
					<span className={s.whenLabel}>before</span>
					{(!ok || twice) && (
						<span className={s.problem}>
							{twice ? "There's an alert then already." : `From 1 to ${most} ${unitNow}s.`}
						</span>
					)}
				</div>
			)}
		</>
	);
}
