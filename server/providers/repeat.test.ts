import ICAL from 'ical.js';
import { describe, expect, it } from 'vitest';
import { icalZone, rrule, vtimezone, zonedTime } from './repeat.ts';

describe('time zone definitions', () => {
	it('are the same Sundays every year where they are', () => {
		const la = vtimezone('America/Los_Angeles', 2026);
		expect(la).toContain('RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU');
		expect(la).toContain('RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU');
		expect(vtimezone('Europe/London', 2026)).toContain('RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU');
		expect(vtimezone('America/Phoenix', 2026)).not.toContain('RRULE');
	});

	it.each([
		'America/Los_Angeles',
		'America/New_York',
		'America/Phoenix',
		'Pacific/Honolulu',
		'America/St_Johns',
		'Europe/London',
		'Australia/Sydney',
		'Asia/Kolkata',
		'Africa/Casablanca',
	])('%s keeps the right time all year', (tz) => {
		const made = icalZone(tz, 2026)!;
		const read = new ICAL.Timezone(new ICAL.Component(ICAL.parse(made.component.toString())));
		for (let t = Date.UTC(2026, 0, 1, 18); t < Date.UTC(2029, 0, 1); t += 5 * 86_400_000) {
			const iso = new Date(t).toISOString();
			expect(zonedTime(iso, tz, read).toJSDate().toISOString()).toBe(iso);
		}
	});
});

it('rules', () => {
	const timed = { allDay: false, start: '2026-10-07T00:30:00.000Z' };
	const timeZone = 'America/Los_Angeles';
	expect(rrule({ freq: 'daily', every: 1, timeZone }, timed)).toBe('FREQ=DAILY');
	expect(rrule({ freq: 'weekly', every: 2, days: [4, 2], timeZone }, timed)).toBe('FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH');
	expect(rrule({ freq: 'yearly', every: 1, until: '2030-10-06', timeZone }, timed)).toBe(
		'FREQ=YEARLY;UNTIL=20301007T065959Z',
	);
	expect(
		rrule({ freq: 'monthly', every: 1, until: '2026-12-31', timeZone }, { allDay: true, start: '2026-10-31' }),
	).toBe('FREQ=MONTHLY;UNTIL=20261231;BYMONTHDAY=31');
});
