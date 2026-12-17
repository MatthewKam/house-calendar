import { describe, expect, it, vi } from 'vitest';

vi.mock('./native', () => ({ isApp: false }));
const { widgetToday } = await import('./widgetToday');

const ev = (o: Record<string, unknown>) =>
	({ id: String(Math.random()), calendarId: 'c', memberIds: [], title: 'Thing', allDay: false, ...o }) as never;
const members = [{ id: 'tayen', color: '#e5484d' }];

describe('widgetToday', () => {
	it("today's and tomorrow's events, all-day first, then by time, in the color of who they're for", () => {
		const today = new Date(2026, 11, 16);
		const at = (h: number, d = 16) => new Date(2026, 11, d, h).toISOString();
		const w = widgetToday(
			[
				ev({ title: 'Soccer', start: at(17), end: at(18), memberIds: ['tayen'] }),
				ev({ title: 'Dentist', start: at(9), end: at(10) }),
				ev({ title: 'Trip', allDay: true, start: '2026-12-15', end: '2026-12-18' }),
				ev({ title: 'Party', start: at(11, 17), end: at(13, 17) }),
				ev({ title: 'Later', start: at(11, 18), end: at(12, 18) }),
			],
			members,
			today,
		);
		expect(w.days.map((d) => d.day)).toEqual(['2026-12-16', '2026-12-17']);
		expect(w.days[0].events.map((e) => e.title)).toEqual(['Trip', 'Dentist', 'Soccer']);
		expect(w.days[0].events[2].color).toBe('#e5484d');
		expect(w.days[0].events[0]).toMatchObject({ allDay: true, start: today.getTime() });
		expect(w.days[1].events.map((e) => e.title)).toEqual(['Trip', 'Party']);
	});

	it('someone else’s busy time says Busy', () => {
		const at = new Date(2026, 11, 16, 9).toISOString();
		expect(
			widgetToday([ev({ title: '', start: at, end: at })], members, new Date(2026, 11, 16)).days[0].events[0].title,
		).toBe('Busy');
	});
});
