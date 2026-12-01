import { describe, expect, it } from 'vitest';
import { deviceZone } from './dates';
import { clockIn, findZones, instantIn, zoneName } from './timeZones';

describe('time zones', () => {
	it('reads a time on a zone’s clock, and back', () => {
		for (const zone of ['America/New_York', 'Asia/Kolkata', 'Pacific/Honolulu', deviceZone()])
			for (const day of ['2026-07-04', '2026-12-31'])
				expect(clockIn(instantIn(day, '00:15', zone), zone)).toEqual({ day, time: '00:15' });
		expect(instantIn('2026-12-01', '17:00', 'America/Los_Angeles')).toBe('2026-12-02T01:00:00.000Z');
	});

	it('names them', () => {
		expect(zoneName('America/Los_Angeles')).toBe('Pacific Time');
		expect(zoneName('America/New_York')).toBe('Eastern Time');
	});

	it('finds them by city or name, this device’s first', () => {
		expect(findZones('')[0].id).toBe(deviceZone());
		expect(findZones('').length).toBeGreaterThan(100);
		expect(findZones('new york').map((z) => z.id)).toContain('America/New_York');
		expect(findZones('eastern').map((z) => z.id)).toContain('America/New_York');
		expect(findZones('kolkata').length).toBe(1);
		expect(findZones('sao paulo').map((z) => z.id)).toEqual(['America/Sao_Paulo']);
		expect(findZones('nowhere at all')).toEqual([]);
		const ids = findZones('').map((z) => z.id);
		expect(new Set(ids).size).toBe(ids.length);
	});
});
