import { useState } from 'react';
import { useMutationState } from '@tanstack/react-query';
import { useGettingThrough, useOnline } from '../../lib/useOnline';
import s from './styles/OfflineBar.module.css';

/**
 * Offline, or a signal too weak to get through: a small note at the top of every screen, so nothing just
 * quietly doesn't work or goes out of step with the family's phones. What's on screen is what was loaded
 * last; offline, edits wait on this device and save once it's back (the count says how many are waiting).
 * A tap shrinks it to its icon (and the count), another brings the words back.
 */
export default function OfflineBar() {
	const online = useOnline();
	const through = useGettingThrough();
	const waiting = useMutationState({ filters: { predicate: (m) => m.state.isPaused } }).length;
	// Mounted only while there's trouble, so the next time starts with the words again.
	if (online && through) return null;
	return <Note online={online} waiting={waiting} />;
}

function Note({ online, waiting }: { online: boolean; waiting: number }) {
	const [small, setSmall] = useState(false);
	const count = `${waiting} ${waiting === 1 ? 'change' : 'changes'}`;
	const words = online
		? 'Weak signal: not syncing, so others’ changes may not show yet.'
		: `Offline. ${waiting > 0 ? `${count} will save when you’re back.` : 'Changes save when you’re back.'}`;
	return (
		<div className={s.place} role="status">
			<button
				type="button"
				className={small ? `${s.bar} ${s.small}` : s.bar}
				aria-expanded={!small}
				aria-label={small ? `${words} Show this note` : `${words} Make this note small`}
				onClick={() => setSmall(!small)}
			>
				<span aria-hidden="true">{online ? '📶' : '☁️'}</span>
				{!small && <span>{words}</span>}
				{small && !online && waiting > 0 && <span>{waiting}</span>}
				{!small && (
					<span className={s.fold} aria-hidden="true">
						–
					</span>
				)}
			</button>
		</div>
	);
}
