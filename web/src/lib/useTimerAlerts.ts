import { useEffect, useRef } from 'react';
import type { CookTimer } from '../../../shared/cook.ts';
import { api } from './api';
import { lengthWords } from './cook';
import { alertsHere } from './usePush';
import { syncTimerAlarms } from './native';

/**
 * A recipe's running cooking timers, whenever they change: set as this phone's own alarms (the iPhone app
 * on iOS 26 and later: heard locked, closed and on silent), and told to the server (PUT /api/push/timers),
 * so each also rings as an alert when it ends on the cook's other devices, and on this one if it has no
 * alarms. The in-app chime can't be heard with the screen off or Sprig closed. Closing the recipe leaves
 * them set; a paused or stopped one is taken back.
 */
export function useTimerAlerts(recipeId: string, recipe: string, timers: CookTimer[]) {
	// Ended ones too, until put away: dropped on this clock, one could be taken back just before the server rings it.
	const running = timers
		.filter((t) => t.pausedLeft == null)
		.map((t) => ({ id: t.id, endsAt: t.endsAt, name: (t.name ?? `${lengthWords(t.minutes)} timer`).slice(0, 60) }));
	const said = JSON.stringify(running);
	// What the server was last told: nothing, at first (so opening a recipe sends nothing).
	const told = useRef('[]');
	useEffect(() => {
		if (said === told.current) return;
		const wait = setTimeout(() => {
			told.current = said;
			const timers = JSON.parse(said) as typeof running;
			void (async () => {
				const alarms = await syncTimerAlarms(
					recipeId,
					timers.map((t) => ({ key: String(t.id), at: t.endsAt, title: t.name })),
				).catch(() => 'unavailable' as const);
				const endpoint = await alertsHere();
				await api
					.pushTimers({
						endpoint,
						recipeId,
						recipe: recipe.slice(0, 300),
						now: Date.now(),
						timers,
						...(alarms === 'on' ? { alarmHere: true } : {}),
					})
					// No alerts (off on this server, a kid's device): the in-app alarm is enough.
					.catch(() => {});
			})();
		}, 400);
		return () => clearTimeout(wait);
	}, [said, recipeId, recipe]);
}
