// The Home Screen's Today widget (ios/App/Controls/TodayWidget.swift): the week's events (who each is for),
// tonight's recipe, the next list reminder and the kids' tasks today, handed to it by the app (a widget can't
// load anything itself). Sent again whenever they change; signed out, emptied, so nothing of the family's
// stays on the Home Screen.

import { useEffect } from 'react';
import { registerPlugin } from '@capacitor/core';
import { addDays, dayKey } from './dates';
import { isApp } from './native';
import { UNASSIGNED } from './color';
import { firstName, isKid } from './people';
import { isDay } from './lists';
import { mealAt, plannedOn, zone } from './meals';
import { taskProgress } from './tasks';
import { sky } from './weather';
import type { CalEvent, Member, Plans, Recipe, SprigList, Task, TaskDone, Weather } from './types';

/** One event as the widget shows it: start and end as times (ms), or a whole day; who it's for. */
export interface WidgetEvent {
	title: string;
	allDay: boolean;
	start: number;
	end: number;
	color: string;
	who: string;
}
export interface WidgetToday {
	/** Each day from today, by its key (YYYY-MM-DD, this phone's), events in order: all-day first, then by time. */
	days: { day: string; events: WidgetEvent[] }[];
	/** Tonight's recipe (the last meal planned today) and when it's eaten. */
	recipe: { title: string; at: number } | null;
	/** The next list reminder today: its list, when (null: any time today), the list's open items, and how many more today. */
	reminder: { list: string; title: string; at: number | null; items: number; more: number } | null;
	/** Each kid's tasks today. */
	kids: { name: string; color: string; done: number; due: number }[];
	/**
	 * The weather (the large widget can show it in place of the kids' tasks), in this device's °F or °C: now,
	 * today's high and low, and the next few hours. `apple`: Apple's, which it asks to be credited.
	 */
	weather: {
		temp: number;
		high: number;
		low: number;
		icon: string;
		label: string;
		rain: number;
		apple: boolean;
		hours: { time: number; temp: number; icon: string }[];
	} | null;
}

/** The days sent: today and the six after (the widget's week, and tomorrow after midnight). */
const DAYS = 7;
/** The most a day sends (the large widget shows about ten). */
const MOST = 20;

type People = Pick<Member, 'id' | 'name' | 'color' | 'stage'>[];

/** "Mia", "Mia, Leo", "Mia +2"; nobody picked: the family's. */
export function whoFor(ids: string[], members: People) {
	const names = members.filter((m) => ids.includes(m.id)).map((m) => firstName(m.name));
	if (!names.length) return 'Family';
	return names.length <= 2 ? names.join(', ') : `${names[0]} +${names.length - 1}`;
}

export interface WidgetSources {
	events: CalEvent[];
	members: People;
	plans?: Plans;
	recipes?: Pick<Recipe, 'id' | 'title'>[];
	lists?: SprigList[];
	tasks?: Task[];
	done?: TaskDone[];
	weather?: Weather;
}

/** The hours sent: this one and the next seven (the iPad's extra-large widget shows six, and they drop off as they pass). */
const HOURS = 8;

function widgetWeather(w: Weather | undefined, now: number): WidgetToday['weather'] {
	if (!w) return null;
	const rise = Date.parse(w.sunrise);
	const set = Date.parse(w.sunset);
	// Day or night by today's sun (tomorrow's comes up about when today's did).
	const isDay = (t: number) => {
		const ofDay = (x: number) => (x - new Date(x).setHours(0, 0, 0, 0)) % 86_400_000;
		return ofDay(t) >= ofDay(rise) && ofDay(t) < ofDay(set);
	};
	const hours = w.hours
		.map((h) => ({ ...h, at: Date.parse(h.time) }))
		.filter((h) => h.at > now - 3_600_000)
		.slice(0, HOURS);
	return {
		temp: Math.round(w.temp),
		high: Math.round(w.high),
		low: Math.round(w.low),
		...sky(w.code, w.isDay),
		rain: w.rainChance,
		apple: w.source === 'apple',
		hours: hours.map((h) => ({ time: h.at, temp: Math.round(h.temp), icon: sky(h.code, isDay(h.at)).icon })),
	};
}

/** What the widget shows, as of `today` (its start) and `now`. */
export function widgetToday(s: WidgetSources, today: Date, now = Date.now()): WidgetToday {
	const { events, members } = s;
	const key = dayKey(today);
	const color = (e: CalEvent) => members.find((m) => e.memberIds.includes(m.id))?.color ?? UNASSIGNED;
	const days = Array.from({ length: DAYS }, (_, i) => {
		const d = addDays(today, i);
		const k = dayKey(d);
		const on = events
			.filter((e) => (e.allDay ? e.start <= k && e.end > k : dayKey(new Date(e.start)) === k))
			.sort((a, b) => (a.allDay === b.allDay ? a.start.localeCompare(b.start) : a.allDay ? -1 : 1))
			.slice(0, MOST);
		return {
			day: k,
			events: on.map((e) => ({
				title: e.title || 'Busy',
				allDay: e.allDay,
				// An all-day one: its day, by this phone's clock.
				start: e.allDay ? d.getTime() : Date.parse(e.start),
				end: e.allDay ? addDays(d, 1).getTime() : Date.parse(e.end),
				color: color(e),
				who: whoFor(e.memberIds, members),
			})),
		};
	});

	const meal = plannedOn(s.plans, key).at(-1);
	const dish = meal && s.recipes?.find((r) => r.id === meal.recipeId);
	const recipe = meal && dish ? { title: dish.title, at: mealAt(key, meal.meal, zone()) } : null;

	// List reminders due today: the timed ones still to come by time, then the ones for any time today.
	const due = (s.lists ?? []).flatMap((l) =>
		l.items
			.filter((i) => !i.done && i.due && (isDay(i.due) ? i.due === key : dayKey(new Date(i.due)) === key))
			.map((i) => ({ list: l, item: i, at: isDay(i.due!) ? null : Date.parse(i.due!) })),
	);
	const upcoming = due
		.filter((r) => r.at === null || r.at >= now)
		.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
	const next = upcoming[0];
	const reminder = next
		? {
				list: next.list.title,
				title: next.item.title,
				at: next.at,
				items: next.list.items.filter((i) => !i.done).length,
				more: upcoming.length - 1,
			}
		: null;

	const kids = members.filter(isKid);
	const progress = s.tasks ? taskProgress(s.tasks, s.done ?? [], key, kids) : new Map();
	return {
		days,
		recipe,
		reminder,
		kids: kids.flatMap((k) => {
			const p = progress.get(k.id);
			return p ? [{ name: firstName(k.name), color: k.color, done: p.done, due: p.due }] : [];
		}),
		weather: widgetWeather(s.weather, now),
	};
}

const WidgetData = registerPlugin<{ save(o: { json: string }): Promise<void> }>('WidgetData');

/** What the widget was last given (from the app or the sign-in screen, whichever sent last). */
let sent = '';

/**
 * In the iPhone app: keeps the widget up to date. null: signed out, so it's emptied; undefined: not loaded
 * yet, so what it has stays.
 */
export function useWidgetToday(today: WidgetToday | null | undefined) {
	const json =
		today === undefined
			? ''
			: JSON.stringify(today ?? { days: [], recipe: null, reminder: null, kids: [], weather: null });
	useEffect(() => {
		if (!isApp || !json || json === sent) return;
		sent = json;
		// An app build from before the widget: nothing to tell.
		WidgetData.save({ json }).catch(() => {});
	}, [json]);
}
