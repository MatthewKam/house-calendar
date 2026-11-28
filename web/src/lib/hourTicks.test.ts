import { describe, expect, it } from 'vitest';
import { BY_HAND, hourTicker } from './hourTicks';

describe('hour ticks', () => {
	it('ticks once per new hour while scrolled by hand, not for the same hour again', () => {
		const t = hourTicker();
		t.byHand(0);
		expect(t.scrolled(8, 10)).toBe(false); // where it starts
		expect(t.scrolled(8, 20)).toBe(false);
		expect(t.scrolled(9, 30)).toBe(true);
		expect(t.scrolled(9, 40)).toBe(false);
		expect(t.scrolled(10, 50)).toBe(true);
	});

	it('stays quiet when Sprig scrolls it itself', () => {
		const t = hourTicker();
		expect(t.scrolled(3, 0)).toBe(false);
		expect(t.scrolled(12, 10)).toBe(false);
	});

	it('ticks on through a fling’s glide, and stops once the scroll has rested', () => {
		const t = hourTicker();
		t.byHand(0);
		t.scrolled(8, 0);
		// The finger's lifted; the glide keeps scrolling, each scroll soon after the last.
		expect(t.scrolled(9, BY_HAND - 1)).toBe(true);
		expect(t.scrolled(10, 2 * BY_HAND - 2)).toBe(true);
		// Then a scroll long after: Sprig's own.
		expect(t.scrolled(14, 10 * BY_HAND)).toBe(false);
	});
});
