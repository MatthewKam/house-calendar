import type { ButtonHTMLAttributes } from 'react';
import { IconButton } from './Button';
import { CloseIcon } from './icons';
import sheet from './styles/Sheet.module.css';

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
	/** For screen readers; "Close" unless it says more ("Close day panel"). */
	label?: string;
}

/** The X that closes a sheet or drawer: a drawn X in the middle of a light grey circle, the same everywhere. */
export function CloseButton({ label = 'Close', className, ...rest }: Props) {
	return (
		<IconButton
			label={label}
			icon={<CloseIcon />}
			className={[sheet.close, className].filter(Boolean).join(' ')}
			{...rest}
		/>
	);
}
