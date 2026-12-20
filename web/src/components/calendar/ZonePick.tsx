import { useRef, useState } from 'react';
import { useTopWhileTyping } from '../../lib/useTopWhileTyping';
import { deviceZone, timeLabel } from '../../lib/dates';
import { findZones, zoneName } from '../../lib/timeZones';
import { Input } from '../ui/Field';
import s from './styles/ZonePick.module.css';

/**
 * The time zone an event's times are in, as a quiet line under them; tapped, a list to pick another from.
 * On another zone than this device's, it says when that is here.
 */
export default function ZonePick({
	value,
	onChange,
	start,
}: {
	value: string;
	onChange: (zone: string) => void;
	/** When it starts (an instant), if that's known. */
	start?: string;
}) {
	const [open, setOpen] = useState(false);
	// On a phone, the search stays at the top while typing, the zones under it.
	const pickBox = useRef<HTMLDivElement>(null);
	useTopWhileTyping(pickBox);
	const [typed, setTyped] = useState('');
	const pick = (zone: string) => {
		onChange(zone);
		setOpen(false);
		setTyped('');
	};
	const here = deviceZone();
	const found = open ? findZones(typed) : [];
	return (
		<div className={s.zone}>
			<button type="button" className={s.line} aria-expanded={open} onClick={() => setOpen(!open)}>
				<span>
					{zoneName(value)}
					{value !== here && start && ` · ${timeLabel(start)} your time`}
				</span>
				<span className={open ? s.turned : undefined} aria-hidden="true">
					›
				</span>
			</button>
			{open && (
				<div
					ref={pickBox}
					className={s.pick}
					onKeyDown={(e) => {
						// Escape closes just this; Enter picks the first, and doesn't save the event.
						if (e.key === 'Escape') {
							e.stopPropagation();
							setOpen(false);
						} else if (e.key === 'Enter' && e.target instanceof HTMLInputElement) {
							e.preventDefault();
							if (typed.trim() && found.length) pick(found[0].id);
						}
					}}
				>
					<Input
						value={typed}
						onChange={(e) => setTyped(e.target.value)}
						placeholder="Search a city or time zone"
						aria-label="Search time zones"
						autoComplete="off"
					/>
					<ul className={s.list} aria-label="Time zones">
						{found.map((z) => (
							<li key={z.id}>
								<button
									type="button"
									className={s.option}
									aria-current={z.id === value || undefined}
									onClick={() => pick(z.id)}
								>
									<span>{z.name}</span>
									<span className={s.city}>{z.id === here ? `${z.city} · this device` : z.city}</span>
								</button>
							</li>
						))}
						{!found.length && <li className={s.none}>No time zone by that name.</li>}
					</ul>
				</div>
			)}
		</div>
	);
}
