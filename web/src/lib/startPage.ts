import { useEffect, useState } from 'react';
import type { Page } from '../components/nav/NavBar';

/**
 * The page Sprig opens on, for this device (Settings, Look and feel): Today unless picked otherwise. The
 * calendar comes as Week or Month, which is only how it opens; the family's own pick (the switch on the
 * calendar) stays as it is until someone flips it. Used when Sprig starts with no page in the address, and
 * when leaving Settings.
 */
export type StartPage = 'today' | 'calendar-week' | 'calendar-month' | 'recipes' | 'tasks' | 'lists';
export const START_PAGES: { id: StartPage; label: string }[] = [
	{ id: 'today', label: 'Today' },
	{ id: 'calendar-week', label: 'Calendar · Week' },
	{ id: 'calendar-month', label: 'Calendar · Month' },
	{ id: 'recipes', label: 'Recipes' },
	{ id: 'tasks', label: 'Tasks' },
	{ id: 'lists', label: 'Lists' },
];
const KEY = 'sprig:start-page';

export function startPage(): StartPage {
	try {
		const kept = localStorage.getItem(KEY);
		return START_PAGES.some((p) => p.id === kept) ? (kept as StartPage) : 'today';
	} catch {
		return 'today';
	}
}

/** The page itself: the calendar either way. */
export const pageOf = (start: StartPage): Page =>
	start === 'calendar-week' || start === 'calendar-month' ? 'calendar' : start;

/** Sprig started with no page in the address (a fresh start, not a link or a refresh): it opened on the pick. */
const freshStart = typeof window !== 'undefined' && !window.location.hash;

/** How the calendar opens when Sprig started fresh on it as Week or Month; null otherwise (the family's pick). */
export function startView(): 'week' | 'month' | null {
	if (!freshStart) return null;
	const start = startPage();
	return start === 'calendar-week' ? 'week' : start === 'calendar-month' ? 'month' : null;
}

/** This device's pick, and changing it. */
export function useStartPage() {
	const [start, setStart] = useState(startPage);
	useEffect(() => {
		const update = () => setStart(startPage());
		window.addEventListener(KEY, update);
		return () => window.removeEventListener(KEY, update);
	}, []);
	const set = (next: StartPage) => {
		try {
			if (next === 'today') localStorage.removeItem(KEY);
			else localStorage.setItem(KEY, next);
		} catch {
			// Private browsing or storage blocked: just this visit.
		}
		setStart(next);
		window.dispatchEvent(new Event(KEY));
	};
	return [start, set] as const;
}
