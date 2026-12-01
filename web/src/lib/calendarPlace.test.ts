import { describe, expect, it } from 'vitest';
import { keptPlace } from './useCalendarView';

describe("the calendar's place, kept for a refresh", () => {
	const at = JSON.stringify({ on: '2026-12-01', cursor: '2026-12-16', main: '2026-12-17' });
	it('is there the same day, and gone the next', () => {
		expect(keptPlace('2026-12-01', at)).toEqual({ cursor: '2026-12-16', main: '2026-12-17' });
		expect(keptPlace('2026-12-02', at)).toBeNull();
	});
	it("isn't anything else that's been kept", () => {
		for (const odd of [null, '', '{', '{}', '"x"', JSON.stringify({ on: '2026-12-01', cursor: 'x', main: 'y' })])
			expect(keptPlace('2026-12-01', odd)).toBeNull();
	});
});
