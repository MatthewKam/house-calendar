import { useSyncExternalStore } from 'react';

// The screen sizes, the same as the CSS's (listed at the top of styles/app.css).

/** Phone-sized screens: the bar along the bottom. */
export const PHONE = '(max-width: 700px)';
/** A phone on its side: too wide for PHONE, too short for the tablet bar. */
export const PHONE_SIDEWAYS = '(orientation: landscape) and (max-height: 500px)';
/** A short computer window (a mouse, under 650px tall): the phone-on-its-side bar down the left. */
export const SHORT_DESKTOP = '(orientation: landscape) and (pointer: fine) and (max-height: 649.98px)';
/** Phones and tablets upright: no room for the week's cards beside the calendar. */
export const NARROW = '(max-width: 959.98px)';
/** Below 1040px: the calendar's condensed month (bars for events) and its week of days side by side. */
export const COMPACT_CALENDAR = '(max-width: 1039.98px)';
/** Smaller than an iPad (or a phone on its side): the condensed month. Every iPad, upright or on its side,
 *  has the full month with each event's name (the week still follows COMPACT_CALENDAR). */
export const COMPACT_MONTH = '(max-width: 743.98px), (orientation: landscape) and (max-height: 500px)';
/** An iPad either way up, and bigger. */
export const TABLET = '(min-width: 744px) and (min-height: 600px)';
/** A big screen. */
export const WIDE = '(min-width: 1401px)';
/** A extra big screen. */
export const EXTRAWIDE = '(min-width: 1601px)';
/** A tablet upright, or smaller (the biggest iPad upright is 1032px wide; the smallest on its side, 1133px):
 *  a recipe fills the screen. A phone on its side is in it too. */
export const UP_TO_TABLET = '(max-width: 1032px)';
/** A touch screen, whatever its size: phones and tablets, not a computer with a mouse. */
export const TOUCH = '(pointer: coarse)';
/** A tablet on its side, or bigger: room for two columns of cards. */
export const LANDSCAPE_TABLET = '(orientation: landscape) and (min-width: 1000px)';

/** Whether a CSS media query matches, updating when the window is resized or rotated. */
export function useMediaQuery(query: string) {
	return useSyncExternalStore(
		(onChange) => {
			const mq = window.matchMedia(query);
			mq.addEventListener('change', onChange);
			return () => mq.removeEventListener('change', onChange);
		},
		() => window.matchMedia(query).matches,
	);
}
