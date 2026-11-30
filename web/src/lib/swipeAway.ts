/** Sideways this far (px) and a press has become a swipe, so it's no longer a tap on a button inside. */
export const SWIPE_START = 8;

/** Whether letting go here sends it away: dragged over a third of its width, or a quick flick. */
export function sentAway(dx: number, width: number, ms: number) {
	const far = Math.abs(dx);
	return far > width / 3 || (far > 30 && far / Math.max(ms, 1) > 0.5);
}
