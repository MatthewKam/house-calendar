import { useEffect, useRef, type RefObject } from 'react';
import { feel } from './haptics';

// A tick for each hour that passes as a finger (or a wheel) scrolls a day's hours, like a picker's: the
// week view (WeekCarousel) and the month's day panel (DayTimeline) feel the same. Not when Sprig scrolls
// them itself (to now, or Today). A fling's glide after the finger lifts ticks on too, as long as the
// scroll keeps going (each scroll within BY_HAND of the last counts as the same hand's).

/** How long (ms) after a finger's move or a wheel a scroll still counts as by hand. */
export const BY_HAND = 400;

/** The counting behind it, apart from the page: whether a scroll to `hour` at `now` ticks. */
export function hourTicker() {
	let hour = -1;
	let by = -Infinity;
	return {
		/** A finger moved, or a wheel turned. */
		byHand(now: number) {
			by = now;
		},
		/** Scrolled to this hour: true to tick (by hand, and a different hour from the last). */
		scrolled(to: number, now: number) {
			let tick = false;
			if (now - by < BY_HAND) {
				by = now;
				tick = hour !== -1 && to !== hour;
			}
			hour = to;
			return tick;
		},
	};
}

/**
 * For a scrolling element of 24 hours: returns its onScroll, which ticks per hour. `hourPx` says how tall
 * an hour is just now (0 while it isn't laid out).
 */
export function useHourTicks(scroller: RefObject<HTMLElement | null>, hourPx: (el: HTMLElement) => number) {
	const ticker = useRef(hourTicker()).current;
	useEffect(() => {
		const el = scroller.current;
		if (!el) return;
		const byHand = () => ticker.byHand(performance.now());
		el.addEventListener('touchmove', byHand, { passive: true });
		el.addEventListener('wheel', byHand, { passive: true });
		return () => {
			el.removeEventListener('touchmove', byHand);
			el.removeEventListener('wheel', byHand);
		};
	}, [scroller, ticker]);
	return () => {
		const el = scroller.current;
		const px = el ? hourPx(el) : 0;
		if (!el || !px) return;
		if (ticker.scrolled(Math.floor(el.scrollTop / px), performance.now())) feel('select');
	};
}
