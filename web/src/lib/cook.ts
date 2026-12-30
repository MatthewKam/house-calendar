// Cooking together (server/cook.ts): this device's own id among the cooks, the name it last cooked
// under, the link to send, and each person's progress in words.

import type { CookPerson, CookTimer } from '../../../shared/cook.ts';
import { SERVER } from './native';

const NAME_KEY = 'sprig-cook-name';

/**
 * This device's cook: in the app ('app'), or on a link's cook-along page ('link'), which are two cooks even
 * on one device (a link opened on the kitchen tablet that's cooking, or trying a link out on the same
 * computer), so neither's ticks overwrite the other's. Kept on the device so coming back (a reload, the
 * next day) is the same cook; a new one each time without storage.
 */
const fallbackIds: Record<string, string> = {};
export function cookId(where: 'app' | 'link' = 'app') {
	const key = where === 'app' ? 'sprig-cook-id' : 'sprig-cook-id-link';
	try {
		const kept = localStorage.getItem(key);
		if (kept) return kept;
		const made = crypto.randomUUID();
		localStorage.setItem(key, made);
		return made;
	} catch {
		return (fallbackIds[key] ??= crypto.randomUUID());
	}
}

/** The name last cooked under on this device ('' if none). */
export function keptName() {
	try {
		return localStorage.getItem(NAME_KEY) ?? '';
	} catch {
		return '';
	}
}
export function keepName(name: string) {
	try {
		localStorage.setItem(NAME_KEY, name);
	} catch {
		// Asked again next time.
	}
}

/** "4:05", "1:02:30". */
export function clock(ms: number) {
	const total = Math.max(0, Math.round(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const sec = String(total % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

/** The link's own calls: /api/cook/<household>/<secret> (hosted.ts lets them through without signing in). */
export const cookBase = (household: string, secret: string) => `/api/cook/${household}/${secret}`;

/** The link to send: the cooking page on Sprig's site (from the phone app too). */
export const cookLink = (household: string, secret: string) =>
	`${SERVER || location.origin}/cook/${household}/${secret}`;

/** "Step 3 of 6 · 2 left to prep · Soup 12:03", or that they're done. */
export function progressWords(p: CookPerson, steps: number, ingredients: number, now: number) {
	const { progress } = p;
	if (progress.doneAt) return 'Done cooking ✓';
	if (!progress.startedAt) return 'Not started yet';
	const parts: string[] = progress.pausedAt ? ['Paused'] : [];
	const next = Array.from({ length: steps }, (_, n) => n).find((n) => !progress.steps.includes(n));
	if (steps) parts.push(next === undefined ? 'All steps done' : `Step ${next + 1} of ${steps}`);
	const toPrep = ingredients - progress.prepped.filter((n) => n < ingredients).length;
	if (ingredients) parts.push(toPrep ? `${toPrep} left to prep` : 'All prepped');
	for (const t of progress.timers)
		parts.push(
			`⏲ ${t.name ?? lengthWords(t.minutes)} ${timerDone(t, now) ? 'done!' : timerClock(t, now)}${t.pausedLeft != null ? ' (paused)' : ''}`,
		);
	return parts.join(' · ');
}

/** "Lasts until 6:30 PM", "until Thu 6:30 PM". */
export function untilWords(until: number) {
	const at = new Date(until);
	const sameDay = at.toDateString() === new Date().toDateString();
	return at.toLocaleString(
		[],
		sameDay ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' },
	);
}

/** A timer's length: "30 sec", "5 min", "1 min 30 sec". */
export function lengthWords(minutes: number) {
	const total = Math.round(minutes * 60);
	const m = Math.floor(total / 60);
	const sec = total % 60;
	return [m ? `${m} min` : '', sec ? `${sec} sec` : ''].filter(Boolean).join(' ') || '0 sec';
}

/** How long a timer has left (ms): paused, what it had when paused. */
export const timerLeft = (t: CookTimer, now: number) => Math.max(0, t.pausedLeft ?? t.endsAt - now);

/** How long it's been going (ms): its length, and any minutes added, less what's left. */
export const timerGone = (t: CookTimer, now: number) =>
	Math.max(0, t.minutes * 60_000 + (t.added ?? 0) - timerLeft(t, now));

/** Its time as it shows: what's left, or (counting up) what's gone by. */
export const timerClock = (t: CookTimer, now: number) => clock(t.up ? timerGone(t, now) : timerLeft(t, now));

/** Counting up instead of down, or back: any time, running or not. */
export const flipTimer = (t: CookTimer): CookTimer => ({ ...t, up: !t.up });

/** It's rung (a paused one never has). */
export const timerDone = (t: CookTimer, now: number) => t.pausedLeft == null && t.endsAt <= now;

/** Paused where it is. */
export const pauseTimer = (t: CookTimer, now: number): CookTimer => ({ ...t, pausedLeft: timerLeft(t, now) });

/** Going again from where it was paused. */
export const resumeTimer = (t: CookTimer, now: number): CookTimer => ({
	...t,
	endsAt: now + (t.pausedLeft ?? 0),
	pausedLeft: null,
});

/** From the start of its length again, running. */
export const restartTimer = (t: CookTimer, now: number): CookTimer => ({
	...t,
	endsAt: now + t.minutes * 60_000,
	pausedLeft: null,
	added: 0,
});

/** A minute more: paused, it stays paused; done, it runs a minute from now. */
export function addMinute(t: CookTimer, now: number): CookTimer {
	const added = (t.added ?? 0) + 60_000;
	if (t.pausedLeft != null) return { ...t, pausedLeft: t.pausedLeft + 60_000, added };
	return { ...t, endsAt: Math.max(t.endsAt, now) + 60_000, added };
}

/** What each ring is known by: a timer that's moved (restarted, a minute more) rings again. */
export const ringKey = (t: CookTimer) => `${t.id}:${t.endsAt}`;

/** A cook's clock and timers: when it started (moved on by each pause), paused since when, and the timers paused with it. */
export interface CookClock {
	startedAt: number;
	pausedAt: number | null;
	held: number[];
	timers: CookTimer[];
}

/** How long it's been cooking: paused, up to the pause; pauses before are left out (startedAt moved on). */
export const cookedFor = (c: Pick<CookClock, 'startedAt' | 'pausedAt'>, now: number) =>
	(c.pausedAt ?? now) - c.startedAt;

/** The timers counting down now (not paused, not done). */
export const runningTimers = (timers: CookTimer[], now: number) =>
	timers.filter((t) => t.pausedLeft == null && !timerDone(t, now));

/** Paused, and with `timersToo`, every running timer with it (to go on again with it). */
export function pauseCook(c: CookClock, now: number, timersToo: boolean): CookClock {
	const held = timersToo ? runningTimers(c.timers, now).map((t) => t.id) : [];
	return {
		...c,
		pausedAt: now,
		held,
		timers: c.timers.map((t) => (held.includes(t.id) ? pauseTimer(t, now) : t)),
	};
}

/** Going again: the pause left out of the cooking time, and the timers paused with it going on (not ones paused on their own). */
export function resumeCook(c: CookClock, now: number): CookClock {
	if (c.pausedAt === null) return c;
	return {
		startedAt: c.startedAt + (now - c.pausedAt),
		pausedAt: null,
		held: [],
		timers: c.timers.map((t) => (c.held.includes(t.id) && t.pausedLeft != null ? resumeTimer(t, now) : t)),
	};
}
