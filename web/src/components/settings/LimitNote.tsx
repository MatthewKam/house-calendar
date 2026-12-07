import type { LimitState } from '../../lib/queries';
import SeePlans from './SeePlans';
import s from './styles/LimitNote.module.css';

/**
 * A limit that's nearly reached, or reached, said before anyone starts (useSmartLimit, useSpaceLimit): calm,
 * not an error, with See plans when Premium has more of it. Nothing while there's room.
 */
export default function LimitNote({ limit, className }: { limit: LimitState | null; className?: string }) {
	if (!limit) return null;
	return (
		<div className={`${s.note} ${limit.state === 'used' ? s.used : s.nearly} ${className ?? ''}`} role="status">
			<p className={s.text}>{limit.text}</p>
			{limit.premium && <SeePlans />}
		</div>
	);
}
