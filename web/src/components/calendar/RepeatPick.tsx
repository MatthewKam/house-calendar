import { FREQS, weekday, type Freq, type Repeat } from '../../../../shared/repeat.ts';
import { deviceZone } from '../../lib/dates';
import { Chip } from '../ui/Chip';
import DateInput from '../ui/DateInput';
import { Input, Select } from '../ui/Field';
import s from './styles/EventDialog.module.css';

/** How an event repeats, as it's being picked. */
export interface RepeatDraft {
	freq: Freq;
	/** As typed. */
	every: string;
	/** Weekly: the days picked besides the one it starts on. */
	days: number[];
	/** The last day it can be on; null: never ends. */
	until: string | null;
	/** Under Custom… */
	custom: boolean;
}

const PRESETS: { label: string; freq: Freq; every: number }[] = [
	{ label: 'Every day', freq: 'daily', every: 1 },
	{ label: 'Every week', freq: 'weekly', every: 1 },
	{ label: 'Every 2 weeks', freq: 'weekly', every: 2 },
	{ label: 'Every month', freq: 'monthly', every: 1 },
	{ label: 'Every year', freq: 'yearly', every: 1 },
];
const FREQ: Record<Freq, { label: string; unit: string }> = {
	daily: { label: 'Daily', unit: 'day' },
	weekly: { label: 'Weekly', unit: 'week' },
	monthly: { label: 'Monthly', unit: 'month' },
	yearly: { label: 'Yearly', unit: 'year' },
};
const WEEK = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** How an event already repeats, to be changed. */
export function fromRepeat(r: Repeat): RepeatDraft {
	const usual = PRESETS.some((p) => p.freq === r.freq && p.every === r.every);
	return {
		freq: r.freq,
		every: String(r.every),
		days: r.days ?? [],
		until: r.until ?? null,
		custom: !usual || !!r.days,
	};
}

/** Whether two come to the same: when it's on, whichever way it was picked. */
export function sameRepeat(a: RepeatDraft | null, b: RepeatDraft | null, day: string) {
	const said = (d: RepeatDraft | null) => JSON.stringify(d && toRepeat(d, day));
	return said(a) === said(b);
}

const everyOf = (d: RepeatDraft) => Number(d.every);
const goodEvery = (d: RepeatDraft) => Number.isInteger(everyOf(d)) && everyOf(d) >= 1 && everyOf(d) <= 99;

/** What's wrong with it, or null. `day`: the day the event starts (YYYY-MM-DD). */
export function repeatProblem(d: RepeatDraft, day: string) {
	if (!goodEvery(d)) return 'It repeats every 1 to 99';
	if (d.until !== null && d.until < day) return 'It stops repeating before it starts';
	return null;
}

/** It as it's sent with the event, by this device's clock or the event's own. */
export function toRepeat(d: RepeatDraft, day: string, timeZone = deviceZone()): Repeat {
	const days = [...new Set([weekday(day), ...d.days])].sort();
	return {
		freq: d.freq,
		every: everyOf(d),
		...(d.freq === 'weekly' && days.length > 1 ? { days } : {}),
		...(d.until ? { until: d.until } : {}),
		timeZone,
	};
}

/**
 * How an event repeats: never, one of the usual ways, or a way of its own (Custom: every so many days,
 * weeks on these days, months or years), and when it stops.
 */
export default function RepeatPick({
	value,
	onChange,
	day,
}: {
	/** null: it doesn't. */
	value: RepeatDraft | null;
	onChange: (v: RepeatDraft | null) => void;
	/** The day it starts (YYYY-MM-DD). */
	day: string;
}) {
	const preset = value && PRESETS.findIndex((p) => p.freq === value.freq && p.every === everyOf(value));
	const first = weekday(day);
	return (
		<>
			<div className={s.pickRow}>
				<span className={s.whenLabel}>Recurring</span>
				<Select
					aria-label="Recurring"
					value={!value ? 'never' : value.custom ? 'custom' : String(preset)}
					onChange={(e) => {
						const v = e.target.value;
						const until = value?.until ?? null;
						if (v === 'never') onChange(null);
						else if (v === 'custom')
							onChange(
								value ? { ...value, custom: true } : { freq: 'weekly', every: '1', days: [], until, custom: true },
							);
						else {
							const p = PRESETS[Number(v)];
							onChange({ freq: p.freq, every: String(p.every), days: [], until, custom: false });
						}
					}}
				>
					<option value="never">Never</option>
					{PRESETS.map((p, i) => (
						<option key={p.label} value={i}>
							{p.label}
						</option>
					))}
					<option value="custom">Custom…</option>
				</Select>
			</div>
			{value?.custom && (
				<>
					<div className={s.pickCustom}>
						<Select
							aria-label="How often"
							value={value.freq}
							onChange={(e) => onChange({ ...value, freq: e.target.value as Freq })}
						>
							{FREQS.map((f) => (
								<option key={f} value={f}>
									{FREQ[f].label}
								</option>
							))}
						</Select>
						<span className={s.whenLabel}>every</span>
						<Input
							type="number"
							inputMode="numeric"
							min={1}
							max={99}
							aria-label={`Every how many ${FREQ[value.freq].unit}s`}
							value={value.every}
							onChange={(e) => onChange({ ...value, every: e.target.value })}
						/>
						<span className={s.whenLabel}>
							{FREQ[value.freq].unit}
							{everyOf(value) === 1 ? '' : 's'}
							{value.freq === 'weekly' && ' on:'}
						</span>
					</div>
					{value.freq === 'weekly' && (
						<div className={s.weekDays} role="group" aria-label="On these days">
							{WEEK.map((name, i) => (
								<Chip
									key={name}
									className={s.weekDay}
									aria-label={name}
									pressed={i === first || value.days.includes(i)}
									// The day it starts is always one of them.
									disabled={i === first}
									onClick={() =>
										onChange({
											...value,
											days: value.days.includes(i) ? value.days.filter((x) => x !== i) : [...value.days, i],
										})
									}
								>
									{name[0]}
								</Chip>
							))}
						</div>
					)}
				</>
			)}
			{value && (
				<div className={s.pickRow}>
					<span className={s.whenLabel}>Stops</span>
					<Select
						aria-label="When it stops repeating"
						value={value.until === null ? 'never' : 'date'}
						onChange={(e) => onChange({ ...value, until: e.target.value === 'never' ? null : day })}
					>
						<option value="never">Never</option>
						<option value="date">On a date</option>
					</Select>
					{value.until !== null && (
						<DateInput
							value={value.until}
							min={day}
							aria-label="The last day"
							onChange={(e) => e.target.value && onChange({ ...value, until: e.target.value })}
						/>
					)}
				</div>
			)}
			{value && repeatProblem(value, day) && <div className={s.problem}>{repeatProblem(value, day)}</div>}
		</>
	);
}
