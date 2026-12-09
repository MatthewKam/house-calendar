import { describe, expect, it } from 'vitest';
import { TOUR_STOPS, around, passOver, placeBubble, whereLabel } from './tour';

describe('the tour', () => {
	it('has one stop for each part it lights, each with words', () => {
		const ids = TOUR_STOPS.map((s) => s.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const s of TOUR_STOPS) {
			expect(s.title.length).toBeGreaterThan(0);
			expect(s.body.length).toBeGreaterThan(0);
		}
		// It starts on Today and ends in Settings, where it can be played again.
		expect(TOUR_STOPS[0].page).toBe('today');
		expect(TOUR_STOPS.at(-1)!.id).toBe('tour-again');
	});

	it('visits each page once, in one go', () => {
		const pages = TOUR_STOPS.map((s) => s.page).filter((p, i, all) => p !== all[i - 1]);
		expect(new Set(pages).size).toBe(pages.length);
	});

	it("says which page it's on, and which of its stops", () => {
		const calendar = TOUR_STOPS.findIndex((s) => s.id === 'calendar-people');
		expect(whereLabel(TOUR_STOPS, calendar)).toBe('Calendar · 2 of 3');
		const rewards = TOUR_STOPS.findIndex((s) => s.id === 'rewards-head');
		expect(whereLabel(TOUR_STOPS, rewards)).toBe('Rewards');
	});

	it('passes over a missing part the way it was going, and turns round at the start', () => {
		expect(passOver(5, 2, 1)).toEqual({ index: 3, dir: 1 });
		expect(passOver(5, 2, -1)).toEqual({ index: 1, dir: -1 });
		expect(passOver(5, 0, -1)).toEqual({ index: 1, dir: 1 });
		expect(passOver(5, 4, 1)).toBeNull();
		expect(passOver(1, 0, -1)).toBeNull();
	});

	it('lights the box around all the parts of a spot, leaving out ones with no size', () => {
		expect(
			around([
				{ left: 10, top: 20, right: 110, bottom: 60 },
				{ left: 0, top: 0, right: 0, bottom: 0 },
				{ left: 30, top: 70, right: 90, bottom: 200 },
			]),
		).toEqual({ x: 10, y: 20, w: 100, h: 180 });
		expect(around([{ left: 5, top: 5, right: 5, bottom: 5 }])).toBeNull();
	});

	it('puts the bubble under the part, else over it, else at the bottom, and always on screen', () => {
		const room = { vw: 400, vh: 800, bw: 300, bh: 200, gap: 14, edge: 16 };
		expect(placeBubble({ x: 0, y: 50, w: 100, h: 50 }, room)).toEqual({ left: 16, top: 114, side: 'below' });
		expect(placeBubble({ x: 300, y: 650, w: 100, h: 50 }, room)).toEqual({ left: 84, top: 436, side: 'above' });
		expect(placeBubble({ x: 0, y: 100, w: 400, h: 600 }, room)).toEqual({ left: 50, top: 584, side: 'over' });
		expect(placeBubble(null, room)).toEqual({ left: 50, top: 300, side: 'over' });
	});
});
