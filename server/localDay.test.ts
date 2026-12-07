import { describe, expect, it } from 'vitest';
import { midnightIn } from './localDay.ts';

describe('midnightIn', () => {
	it("is today's midnight where the family is", () => {
		const noon = Date.parse('2026-12-01T12:00:00Z');
		expect(midnightIn('UTC', noon)).toBe('2026-12-01T00:00:00.000Z');
		// 2 AM in Honolulu, 7 AM in New York, 9 PM in Tokyo.
		expect(midnightIn('Pacific/Honolulu', noon)).toBe('2026-12-01T10:00:00.000Z');
		expect(midnightIn('America/New_York', noon)).toBe('2026-12-01T05:00:00.000Z');
		expect(midnightIn('Asia/Tokyo', noon)).toBe('2026-11-30T15:00:00.000Z');
	});

	it('holds over a clock change', () => {
		// New York springs forward at 2 AM on 2027-03-14: midnight was still EST.
		expect(midnightIn('America/New_York', Date.parse('2027-03-14T18:00:00Z'))).toBe('2027-03-14T05:00:00.000Z');
		// And falls back on 2027-11-07: midnight was still EDT.
		expect(midnightIn('America/New_York', Date.parse('2027-11-07T18:00:00Z'))).toBe('2027-11-07T04:00:00.000Z');
	});
});
