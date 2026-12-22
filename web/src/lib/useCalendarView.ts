import { useEffect, useMemo, useState } from 'react';
import { addDays, addMonths, dayKey, fromDayKey, monthGridDays, startOfWeek } from './dates';
import { useSetSetting, useSettings } from './queries';
import { useTourScene } from './tour';
import { COMPACT_CALENDAR, useMediaQuery } from './useMediaQuery';
import { startView } from './startPage';

export type View = 'month' | 'week';

const KEPT = 'sprig:calendar-at';
/** Where this tab's calendar was before a refresh; null when that was on another day, or there's none. */
export function keptPlace(today: string, kept = read()): { cursor: string; main: string } | null {
	try {
		const at = JSON.parse(kept ?? 'null') as { on: string; cursor: string; main: string } | null;
		const day = (x: unknown) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
		return at && at.on === today && day(at.cursor) && day(at.main) ? { cursor: at.cursor, main: at.main } : null;
	} catch {
		return null;
	}
}
function read() {
	try {
		return sessionStorage.getItem(KEPT);
	} catch {
		return null;
	}
}

/**
 * The calendar on screen: Month or Week (saved with the display's settings, so a refresh reopens it),
 * any day inside it (the cursor), its days, the day open in the side panel, the day in the middle of the
 * week below 1040px (its days side by side), and moving between them.
 * A refresh stays on the same days (until the day's over).
 * At midnight it moves to the new day if the old one was on screen.
 */
export function useCalendarView(today: string) {
	const settings = useSettings();
	const setSetting = useSetSetting();
	// The tour shows the month and the week in turn, without changing the one picked.
	const tourView = useTourScene().calendarView;
	// Opened fresh on the calendar as Week or Month (this device's pick, lib/startPage.ts): that, until the
	// switch is flipped. Otherwise the family's pick.
	const [opening, setOpening] = useState(startView);
	const view: View = tourView ?? opening ?? (settings.data?.view === 'month' ? 'month' : 'week');
	// Any day inside the month or week on screen.
	const [kept] = useState(() => keptPlace(today));
	const [cursor, setCursor] = useState(() => (kept ? fromDayKey(kept.cursor) : new Date()));
	// The day shown in the side panel; null when it's closed.
	const [selected, setSelected] = useState<string | null>(null);
	// Below 1040px the week shows a day in the middle with the days either side; it opens on today (or where it was).
	const compact = useMediaQuery(COMPACT_CALENDAR);
	const [main, setMain] = useState(kept?.main ?? today);
	// When Today was last tapped: the week brings the time now to its middle.
	const [todayAt, setTodayAt] = useState(0);
	const days = useMemo(
		() =>
			view === 'month' ? monthGridDays(cursor) : Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(cursor), i)),
		[view, cursor],
	);

	// At midnight, move to the new day if the old one was on screen.
	const [shownToday, setShownToday] = useState(today);
	if (today !== shownToday) {
		setShownToday(today);
		if (days.some((d) => dayKey(d) === shownToday)) setCursor(fromDayKey(today));
		if (selected === shownToday) setSelected(today);
		if (main === shownToday) setMain(today);
	}
	const at = dayKey(cursor);
	useEffect(() => {
		try {
			sessionStorage.setItem(KEPT, JSON.stringify({ on: today, cursor: at, main }));
		} catch {
			// No storage: a refresh goes to today.
		}
	}, [today, at, main]);
	// The middle day, kept inside the week on screen (today if it's there, else the week's first day).
	const has = (key: string) => days.some((d) => dayKey(d) === key);
	const mainDay = view === 'week' && !has(main) ? (has(today) ? today : dayKey(days[0])) : main;

	return {
		view,
		cursor,
		setCursor,
		selected,
		setSelected,
		days,
		/** When Today was last tapped (0 before): the week's hours glide to the time now. */
		todayAt,
		/** The day in the middle of the week's days side by side (below 1040px). */
		main: mainDay,
		/** Puts a day in the middle, moving to its week when it's in the next or last one. */
		setMain: (key: string) => {
			setMain(key);
			if (!has(key)) setCursor(fromDayKey(key));
		},
		/** A month or week forward (1) or back (-1); the week's middle day moves along with it. */
		step: (n: number) => {
			setCursor(view === 'month' ? addMonths(cursor, n) : addDays(cursor, 7 * n));
			if (view === 'week') setMain(dayKey(addDays(fromDayKey(mainDay), 7 * n)));
		},
		goToday: () => {
			setCursor(new Date());
			setMain(today);
			setTodayAt(Date.now());
			if (selected) setSelected(today);
		},
		changeView: (next: View) => {
			// Keep the selected day in view when switching between month and week.
			if (selected) setCursor(fromDayKey(selected));
			setOpening(null);
			setSetting.mutate({ key: 'view', value: next });
		},
		/**
		 * The day a new event starts on: the day open in the panel, else today if it's on screen, else
		 * the first day shown (the 1st, in Month view). Below 1040px, the week's middle day.
		 */
		newEventDay: () => {
			if (selected) return selected;
			if (view === 'week' && compact) return mainDay;
			const shownDays = view === 'month' ? days.filter((d) => d.getMonth() === cursor.getMonth()) : days;
			return shownDays.some((d) => dayKey(d) === today) ? today : dayKey(shownDays[0]);
		},
	};
}
