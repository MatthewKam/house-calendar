import { useRef, type InputHTMLAttributes } from 'react';
import d from './styles/DateInput.module.css';
import { useField } from './Field';

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>;

/**
 * A date field with its calendar button joined on, so the two look like one box. Password managers (LastPass,
 * 1Password, Bitwarden) are told to leave it alone, since their icon lands on the browser's own.
 * `className` styles the input.
 */
export default function DateInput(props: Props) {
	return <PickerInput type="date" {...props} />;
}

/** A time field with its clock button, the same way. */
export function TimeInput(props: Props) {
	return <PickerInput type="time" {...props} />;
}

function PickerInput({ type, ...props }: Props & { type: 'date' | 'time' }) {
	const input = useRef<HTMLInputElement>(null);
	// Inside a Field: tied to its label and hint.
	const field = useField();
	function pick() {
		const el = input.current;
		if (!el) return;
		try {
			el.showPicker();
		} catch {
			// Older browsers: focusing it is the next best thing.
			el.focus();
		}
	}
	return (
		<span className={d.wrap}>
			<input
				ref={input}
				type={type}
				autoComplete="off"
				data-lpignore="true"
				data-1p-ignore="true"
				data-bwignore="true"
				data-form-type="other"
				{...field}
				{...props}
				className={`${d.input} ${type === 'time' ? d.time : ''} ${props.className ?? ''}`}
			/>
			<button
				type="button"
				className={d.pick}
				onClick={pick}
				disabled={props.disabled}
				aria-label={props['aria-label'] ? `Pick ${props['aria-label'].toLowerCase()}` : `Pick a ${type}`}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					{type === 'date' ? (
						<>
							<rect x="3.5" y="5" width="17" height="15" rx="2.5" />
							<path d="M3.5 10h17M8 3v4M16 3v4" />
						</>
					) : (
						<>
							<circle cx="12" cy="12" r="8.5" />
							<path d="M12 7v5l3.2 2" />
						</>
					)}
				</svg>
			</button>
		</span>
	);
}
