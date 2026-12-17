// The Home Screen's Today widget (ios/App/Controls/TodayWidget.swift): today's and tomorrow's events, handed
// to it by the app (a widget can't load anything itself), so it's right after midnight too. Sent again
// whenever they change; signed out, emptied, so nothing of the family's stays on the Home Screen.

import { useEffect } from 'react';
import { registerPlugin } from '@capacitor/core';
import { addDays, dayKey } from './dates';
import { isApp } from './native';
import { UNASSIGNED } from './color';
import type { CalEvent, Member } from './types';

/** One event as the widget shows it: start and end as times (ms), or a whole day. */
export interface WidgetEvent {
	title: string;
	allDay: boolean;
	start: number;
	end: number;
	color: string;
}
export interface WidgetToday {
	/** Each day by its key (YYYY-MM-DD, this phone's), events in order: all-day first, then by time. */
	days: { day: string; events: WidgetEvent[] }[];
}

/** The most a day sends (the large widget shows about ten). */
const MOST = 20;

/** Today's and tomorrow's events for the widget. */
export function widgetToday(events: CalEvent[], members: Pick<Member, 'id' | 'color'>[], today: Date): WidgetToday {
	const color = (e: CalEvent) => members.find((m) => e.memberIds.includes(m.id))?.color ?? UNASSIGNED;
	const days = [today, addDays(today, 1)].map((d) => {
		const key = dayKey(d);
		const on = events
			.filter((e) => (e.allDay ? e.start <= key && e.end > key : dayKey(new Date(e.start)) === key))
			.sort((a, b) => (a.allDay === b.allDay ? a.start.localeCompare(b.start) : a.allDay ? -1 : 1))
			.slice(0, MOST);
		return {
			day: key,
			events: on.map((e) => ({
				title: e.title || 'Busy',
				allDay: e.allDay,
				// An all-day one: its day, by this phone's clock.
				start: e.allDay ? d.getTime() : Date.parse(e.start),
				end: e.allDay ? addDays(d, 1).getTime() : Date.parse(e.end),
				color: color(e),
			})),
		};
	});
	return { days };
}

const WidgetData = registerPlugin<{ save(o: { json: string }): Promise<void> }>('WidgetData');

/** What the widget was last given (from the app or the sign-in screen, whichever sent last). */
let sent = '';

/**
 * In the iPhone app: keeps the widget's events up to date. null: signed out, so it's emptied; undefined:
 * not loaded yet, so what it has stays.
 */
export function useWidgetToday(today: WidgetToday | null | undefined) {
	const json = today === undefined ? '' : JSON.stringify(today ?? { days: [] });
	useEffect(() => {
		if (!isApp || !json || json === sent) return;
		sent = json;
		// An app build from before the widget: nothing to tell.
		WidgetData.save({ json }).catch(() => {});
	}, [json]);
}
