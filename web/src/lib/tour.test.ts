import { describe, expect, it } from 'vitest';
import { TOUR_SECTIONS, TOUR_STOPS, around, contents, inSection, passOver, placeBubble, whereLabel } from './tour';

describe('the tour', () => {
	it('has one stop for each part it lights, each with words', () => {
		const ids = TOUR_STOPS.map((s) => s.id);
		expect(new Set(ids).size).toBe(ids.length);
		for (const s of TOUR_STOPS) {
			expect(s.spots.length).toBeGreaterThan(0);
			expect(s.title.length).toBeGreaterThan(0);
			expect(s.body.length).toBeGreaterThan(0);
		}
		// It starts on Today and ends in Settings, where it can be played again.
		expect(TOUR_STOPS[0].page).toBe('today');
		expect(TOUR_STOPS.at(-1)!.page).toBe('settings');
		expect(TOUR_STOPS.at(-1)!.body).toMatch(/tour again/);
	});

	it('goes through each section once, in one go, in the order of its contents', () => {
		const sections = TOUR_STOPS.map((s) => s.section).filter((x, i, all) => x !== all[i - 1]);
		expect(new Set(sections).size).toBe(sections.length);
		const order = TOUR_SECTIONS.map((x) => x.id);
		expect(sections).toEqual(order.filter((x) => sections.includes(x)));
	});

	it('lists each section in its contents, with its first stop and how many it has', () => {
		const toc = contents(TOUR_STOPS);
		expect(toc[0]).toMatchObject({ id: 'today', name: 'Today', first: 0 });
		expect(toc.reduce((n, x) => n + x.count, 0)).toBe(TOUR_STOPS.length);
		for (const x of toc) expect(TOUR_STOPS[x.first].section).toBe(x.id);
		expect(inSection(TOUR_STOPS, toc[1].first)).toEqual({ at: 0, of: toc[1].count });
	});

	it("says which page it's on, and which of its stops", () => {
		const calendar = TOUR_STOPS.findIndex((s) => s.id === 'calendar-week');
		expect(whereLabel(TOUR_STOPS, calendar)).toBe('Calendar · 2 of 4');
		// A section of one stop: just its name.
		expect(whereLabel([{ ...TOUR_STOPS[0], section: 'say' }], 0)).toBe('Say it');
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
