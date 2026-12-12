import { useEffect, useRef } from 'react';
import type { CookTimer } from '../../../shared/cook.ts';
import { api } from './api';
import { lengthWords } from './cook';
import { alertsHere } from './usePush';

/**
 * A recipe's running cooking timers, told to the server (PUT /api/push/timers) whenever they change, so
 * each also rings as an alert when it ends: on this device if its alerts are on, and on the cook's other
 * devices. The in-app alarm can't be heard with the screen off, Sprig closed or an iPhone on silent.
 * Closing the recipe leaves them set; a paused or stopped one is taken back.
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
			void alertsHere().then((endpoint) =>
				api
					.pushTimers({
						endpoint,
						recipeId,
						recipe: recipe.slice(0, 300),
						now: Date.now(),
						timers: JSON.parse(said),
					})
					// No alerts (off on this server, a kid's device): the in-app alarm is enough.
					.catch(() => {}),
			);
		}, 400);
		return () => clearTimeout(wait);
	}, [said, recipeId, recipe]);
}
