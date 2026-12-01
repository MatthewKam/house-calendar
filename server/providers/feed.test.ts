import { describe, expect, it } from 'vitest';
import ICAL from 'ical.js';
import { readFeed } from './feed.ts';

const from = new Date('2026-09-01T00:00:00Z');
const to = new Date('2027-12-01T00:00:00Z');
const HOME = 'America/Los_Angeles';
const cal = (...lines: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...lines, 'END:VCALENDAR'].join('\r\n');
const ev = (...lines: string[]) => ['BEGIN:VEVENT', ...lines, 'END:VEVENT'];
const read = (...lines: string[]) => readFeed(cal(...lines), from, to, HOME).events;
const starts = (...lines: string[]) => read(...lines).map((e) => e.start);

describe('another app’s calendar', () => {
	it('has every event in the file, with its place and notes', () => {
		const { name, events } = readFeed(
			cal(
				'X-WR-CALNAME:Tigers 8U',
				...ev('UID:a', 'SUMMARY:Game', 'DTSTART:20261106T010000Z', 'DTEND:20261106T020000Z', 'LOCATION:Field 2'),
				...ev('UID:b', 'SUMMARY:Practice', 'DTSTART:20261108T010000Z', 'DURATION:PT90M', 'DESCRIPTION:Bring water'),
				...ev('UID:c', 'SUMMARY:Off', 'STATUS:CANCELLED', 'DTSTART:20261109T010000Z'),
				...ev('UID:d', 'SUMMARY:Picture day', 'DTSTART;VALUE=DATE:20261110'),
			),
			from,
			to,
			HOME,
		);
		expect(name).toBe('Tigers 8U');
		expect(events).toMatchObject([
			{ remoteId: 'a', title: 'Game', location: 'Field 2', start: '2026-11-06T01:00:00.000Z', timeZone: null },
			{ remoteId: 'b', notes: 'Bring water', end: '2026-11-08T02:30:00.000Z' },
			{ remoteId: 'd', allDay: true, start: '2026-11-10', end: '2026-11-11' },
		]);
	});

	it("uses the server's time zones, never the file's, and leaves them as they were", () => {
		const before = ICAL.TimezoneService.has('America/New_York');
		const bad = ['BEGIN:VTIMEZONE', 'TZID:America/New_York', 'BEGIN:STANDARD', 'DTSTART:19700101T000000'];
		const bad2 = ['TZOFFSETFROM:+0900', 'TZOFFSETTO:+0900', 'END:STANDARD', 'END:VTIMEZONE'];
		expect(starts(...bad, ...bad2, ...ev('UID:a', 'DTSTART;TZID=America/New_York:20261110T090000'))).toEqual([
			'2026-11-10T14:00:00.000Z',
		]);
		expect(ICAL.TimezoneService.has('America/New_York')).toBe(before);
	});

	it("knows Outlook's zones, and takes the calendar's or the family's for times without one", () => {
		expect(starts(...ev('UID:a', 'DTSTART;TZID=Eastern Standard Time:20261110T090000'))).toEqual([
			'2026-11-10T14:00:00.000Z',
		]);
		expect(starts(...ev('UID:a', 'DTSTART:20261110T090000'))).toEqual(['2026-11-10T17:00:00.000Z']);
		expect(starts('X-WR-TIMEZONE:America/Chicago', ...ev('UID:a', 'DTSTART:20261110T090000'))).toEqual([
			'2026-11-10T15:00:00.000Z',
		]);
	});

	it('repeats at the same time through the clocks changing, without its skipped day and with its moved one', () => {
		const events = read(
			...ev(
				'UID:p#1',
				'SUMMARY:Practice',
				'DTSTART;TZID=America/Los_Angeles:20261021T170000',
				'DTEND;TZID=America/Los_Angeles:20261021T180000',
				'RRULE:FREQ=WEEKLY;UNTIL=20261119T010000Z',
				'EXDATE:20261029T000000Z',
			),
			...ev(
				'UID:p#1',
				'SUMMARY:Practice (late)',
				'RECURRENCE-ID:20261112T010000Z',
				'DTSTART:20261112T030000Z',
				'DTEND:20261112T040000Z',
			),
		);
		expect(events.map((e) => [e.title, e.start])).toEqual([
			['Practice', '2026-10-22T00:00:00.000Z'],
			['Practice', '2026-11-05T01:00:00.000Z'],
			['Practice (late)', '2026-11-12T03:00:00.000Z'],
			['Practice', '2026-11-19T01:00:00.000Z'],
		]);
		expect(new Set(events.map((e) => e.remoteId.split('#')[0]))).toEqual(new Set(['p%231']));
	});

	it('keeps events that share an id, or have none, apart', () => {
		const ids = read(
			...ev('UID:x', 'DTSTART:20261106T010000Z'),
			...ev('UID:x', 'DTSTART:20261107T010000Z'),
			...ev('SUMMARY:A', 'DTSTART:20261106T010000Z'),
			...ev('SUMMARY:B', 'DTSTART:20261106T010000Z'),
		).map((e) => e.remoteId);
		expect(new Set(ids).size).toBe(4);
	});

	it('leaves out an event it can’t read, and is empty when there are none', () => {
		expect(read(...ev('UID:a', 'DTSTART:nonsense'), ...ev('UID:b', 'DTSTART:20261106T010000Z'))).toHaveLength(1);
		expect(read()).toEqual([]);
	});

	it('says plainly what isn’t a calendar, with nothing of it in the words', () => {
		expect(() => readFeed('<html>Sign in</html>', from, to, HOME)).toThrow("That link isn't a calendar");
		expect(() => readFeed('BEGIN:VCALENDAR\r\nsecret', from, to, HOME)).toThrow(/^Sprig couldn't read that calendar$/);
	});

	it('is stopped when its rules take too long, and never repeats by the second', () => {
		expect(starts(...ev('UID:a', 'DTSTART:20261106T010000Z', 'RRULE:FREQ=SECONDLY'))).toHaveLength(1);
		const many = Array.from({ length: 400 }, (_, i) =>
			ev(`UID:${i}`, 'DTSTART:19000101T000000Z', 'RRULE:FREQ=DAILY'),
		).flat();
		const t = Date.now();
		expect(() => read(...many)).toThrow('too complicated');
		expect(Date.now() - t).toBeLessThan(8_000);
	}, 15_000);
});
