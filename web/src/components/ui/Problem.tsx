import { useEffect, type ReactNode } from 'react';
import { problemText } from '../../lib/api';
import { feel } from '../../lib/haptics';
import s from './styles/Problem.module.css';
import { Button } from './Button';

/**
 * Something that went wrong, said plainly, with a way to try again. `kind`: a card's own small box, a
 * whole page's, or the kids' (a picture and a big button: nothing that looks like failing).
 */
export default function Problem({
	message,
	onRetry,
	retryLabel = 'Try again',
	kind = 'card',
	className,
	onLeave,
	action,
}: {
	message: string;
	onRetry?: () => void;
	retryLabel?: string;
	kind?: 'card' | 'page' | 'kid';
	className?: string;
	/** Kid mode broke as a whole: the grown-ups' way out (it asks for a PIN, as Exit does). */
	onLeave?: () => void;
	/** Something else to press (See plans), instead of or beside Try again. */
	action?: ReactNode;
}) {
	// A warning buzz as it shows (lib/haptics); never for the kids, where nothing should feel like failing.
	useEffect(() => {
		if (kind !== 'kid') feel('warn');
	}, [kind]);
	if (kind === 'kid') {
		return (
			<div className={`${s.kid} ${className ?? ''}`} role="alert">
				<span className={s.kidPicture} aria-hidden="true">
					🌱
				</span>
				{onRetry && (
					<Button variant="primary" size="lg" onClick={onRetry}>
						Let's try again
					</Button>
				)}
				{onLeave && (
					<Button variant="link" size="sm" onClick={onLeave}>
						Grown-ups: leave kid mode
					</Button>
				)}
			</div>
		);
	}
	return (
		<div className={`${kind === 'page' ? s.page : s.card} ${className ?? ''}`} role="alert">
			<p className={s.message}>{message}</p>
			{onRetry && (
				<Button variant="link" size="sm" onClick={onRetry}>
					{retryLabel}
				</Button>
			)}
			{action}
		</div>
	);
}

/** Something that couldn't load, in words: the reason when it's one to show (problemText), else just that. */
export function loadProblem(what: string, error: Error | null) {
	const why = problemText(error, '');
	return why ? `Couldn't load ${what}: ${why}` : `Couldn't load ${what}.`;
}
