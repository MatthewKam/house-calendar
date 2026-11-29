import { useState } from 'react';
import {
	ALL_DAY_ALERTS,
	DAY_MINUTES,
	MOST_MINUTES,
	TIMED_ALERTS,
	alertLabel,
	inUnits,
	wholeDays,
} from '../../../../shared/eventAlerts.ts';
import { Input, Select } from '../ui/Field';
import s from './styles/EventDialog.module.css';

const UNIT = { minute: 1, hour: 60, day: DAY_MINUTES, week: 7 * DAY_MINUTES };
type Unit = keyof typeof UNIT;

/**
 * Your alert on an event: none, at its time, or so long before (a number of your own under Custom). All
 * day, it's by the day, at 8 in the morning.
 */
export default function AlertPick({
	value,
	onChange,
	allDay,
	disabled,
}: {
	/** Minutes before; null: none. */
	value: number | null;
	onChange: (minutes: number | null) => void;
	allDay: boolean;
	disabled?: boolean;
}) {
	const shown = value !== null && allDay ? wholeDays(value) : value;
	const choices = allDay ? ALL_DAY_ALERTS : TIMED_ALERTS;
	const [custom, setCustom] = useState(false);
	const [unit, setUnit] = useState<Unit>('minute');
	const [amount, setAmount] = useState('');
	const units = (Object.keys(UNIT) as Unit[]).filter((u) => !allDay || UNIT[u] >= DAY_MINUTES);
	const unitNow = units.includes(unit) ? unit : 'day';
	const most = MOST_MINUTES / UNIT[unitNow];
	const n = Number(amount);
	const valid = Number.isInteger(n) && n >= 1 && n <= Math.floor(most);
	const set = (a: string, u: Unit) => {
		setAmount(a);
		setUnit(u);
		const x = Number(a);
		if (Number.isInteger(x) && x >= 1 && x * UNIT[u] <= MOST_MINUTES) onChange(x * UNIT[u]);
	};
	return (
		<>
			<div className={s.pickRow}>
				<span className={s.whenLabel}>Alert</span>
				<Select
					aria-label="Alert"
					disabled={disabled}
					value={custom ? 'custom' : (shown ?? 'none')}
					onChange={(e) => {
						const v = e.target.value;
						setCustom(v === 'custom');
						if (v !== 'custom') return onChange(v === 'none' ? null : Number(v));
						// Starting from what's picked, or a day (all day) or 15 minutes before.
						const from = inUnits(shown || (allDay ? DAY_MINUTES : 15));
						set(String(from.amount), from.unit);
					}}
				>
					<option value="none">None</option>
					{choices.map((m) => (
						<option key={m} value={m}>
							{alertLabel(m, allDay)}
						</option>
					))}
					{/* A custom one set before. */}
					{!custom && shown !== null && !choices.includes(shown) && (
						<option value={shown}>{alertLabel(shown, allDay)}</option>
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
						max={Math.floor(most)}
						aria-label="How many"
						disabled={disabled}
						value={amount}
						onChange={(e) => set(e.target.value, unitNow)}
					/>
					<Select
						aria-label="Minutes, hours, days or weeks"
						disabled={disabled}
						value={unitNow}
						onChange={(e) => set(amount, e.target.value as Unit)}
					>
						{units.map((u) => (
							<option key={u} value={u}>
								{n === 1 ? u : `${u}s`}
							</option>
						))}
					</Select>
					<span className={s.whenLabel}>before</span>
					{!valid && (
						<span className={s.problem}>
							From 1 to {Math.floor(most)} {unitNow}s.
						</span>
					)}
				</div>
			)}
		</>
	);
}
