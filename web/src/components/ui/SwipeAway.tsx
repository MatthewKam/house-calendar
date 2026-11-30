import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react';
import { SWIPE_START, sentAway } from '../../lib/swipeAway';
import s from './styles/SwipeAway.module.css';

/**
 * Something that floats (a toast, an alert) that a swipe left or right, or a drag with a mouse, sends off
 * the screen. Buttons inside still take taps. It moves by `translate`, which leaves what's inside its own
 * `transform`.
 */
export default function SwipeAway({
	onAway,
	spin,
	className,
	children,
}: {
	/** It's gone, to this side: -1 left, 1 right. */
	onAway: (side: -1 | 1) => void;
	/** It spins as it flies off. */
	spin?: boolean;
	className?: string;
	children: ReactNode;
}) {
	const el = useRef<HTMLDivElement>(null);
	const press = useRef<{ id: number; x: number; at: number } | null>(null);
	const swiping = useRef(false);
	const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(leaving.current), []);

	function move(dx: number, smooth: boolean) {
		const box = el.current!;
		box.style.transition = smooth ? '' : 'none';
		box.style.translate = dx ? `${dx}px 0` : '';
		box.style.opacity = dx ? String(Math.max(0, 1 - Math.abs(dx) / box.offsetWidth)) : '';
	}
	function down(e: PointerEvent) {
		if (!e.isPrimary || e.button !== 0 || leaving.current) return;
		press.current = { id: e.pointerId, x: e.clientX, at: e.timeStamp };
		swiping.current = false;
	}
	function drag(e: PointerEvent) {
		const p = press.current;
		if (p?.id !== e.pointerId) return;
		const dx = e.clientX - p.x;
		if (!swiping.current) {
			if (Math.abs(dx) < SWIPE_START) return;
			swiping.current = true;
			el.current!.setPointerCapture(e.pointerId);
		}
		move(dx, false);
	}
	function up(e: PointerEvent) {
		const p = press.current;
		if (p?.id !== e.pointerId) return;
		press.current = null;
		if (!swiping.current) return;
		const dx = e.clientX - p.x;
		if (sentAway(dx, el.current!.offsetWidth, e.timeStamp - p.at)) {
			const side = dx < 0 ? -1 : 1;
			move(side * window.innerWidth, true);
			if (spin) el.current!.style.rotate = `${side * 180}deg`;
			leaving.current = setTimeout(() => onAway(side), 200); // as long as the slide (SwipeAway.module.css)
		} else move(0, true);
	}
	function cancel(e: PointerEvent) {
		if (press.current?.id !== e.pointerId) return;
		press.current = null;
		move(0, true);
	}

	return (
		<div
			ref={el}
			className={className ? `${s.swipe} ${className}` : s.swipe}
			onPointerDown={down}
			onPointerMove={drag}
			onPointerUp={up}
			onPointerCancel={cancel}
			onClickCapture={(e) => {
				// The click a swipe ends with isn't a tap on the button it began on.
				if (swiping.current && e.detail > 0) {
					e.stopPropagation();
					e.preventDefault();
				}
				swiping.current = false;
			}}
		>
			{children}
		</div>
	);
}
