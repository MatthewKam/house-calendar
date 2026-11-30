import type { ReactNode } from 'react';
import s from './styles/Floats.module.css';

/**
 * Where what floats over every page goes (toasts and time-to-leave alerts; the offline note stays at the top): stacked at the
 * bottom right, or on a phone along the bottom above the bar, so two at once never cover each other. `kid`:
 * kid mode's own bar, a taller one.
 */
export default function Floats({ kid, children }: { kid?: boolean; children: ReactNode }) {
	return <div className={kid ? `${s.floats} ${s.kid}` : s.floats}>{children}</div>;
}
