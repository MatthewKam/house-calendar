import s from './styles/InfoButton.module.css';

/** ⓘ beside a title: shows what it is (and hides it again). */
export function InfoButton({ about, open, onToggle }: { about: string; open: boolean; onToggle: () => void }) {
	return (
		<button type="button" className={s.info} aria-label={`About ${about}`} aria-expanded={open} onClick={onToggle}>
			i
		</button>
	);
}
