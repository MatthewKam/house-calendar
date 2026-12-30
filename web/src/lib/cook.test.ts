import { describe, expect, it } from 'vitest';
import {
	addMinute,
	flipTimer,
	timerClock,
	timerGone,
	cookedFor,
	lengthWords,
	pauseCook,
	pauseTimer,
	restartTimer,
	resumeCook,
	resumeTimer,
	ringKey,
	timerDone,
	timerLeft,
} from './cook';

const t0 = { id: 1, minutes: 5, endsAt: 300_000, name: null };

describe('lengthWords', () => {
	it('says minutes and seconds', () => {
		expect(lengthWords(5)).toBe('5 min');
		expect(lengthWords(0.5)).toBe('30 sec');
		expect(lengthWords(1.5)).toBe('1 min 30 sec');
	});
});

describe('cook timers', () => {
	it('pauses and goes on from where it was', () => {
		const paused = pauseTimer(t0, 100_000);
		expect(timerLeft(paused, 250_000)).toBe(200_000);
		expect(timerDone(paused, 999_000)).toBe(false);
		const going = resumeTimer(paused, 500_000);
		expect(going.endsAt).toBe(700_000);
		expect(going.pausedLeft).toBeNull();
	});

	it('restarts from its whole length, running', () => {
		const r = restartTimer(pauseTimer(t0, 100_000), 400_000);
		expect(r).toMatchObject({ endsAt: 700_000, pausedLeft: null });
	});

	it('adds a minute: to the end, to a paused one, or from now once done', () => {
		expect(addMinute(t0, 100_000).endsAt).toBe(360_000);
		expect(addMinute(pauseTimer(t0, 100_000), 120_000).pausedLeft).toBe(260_000);
		const again = addMinute(t0, 400_000);
		expect(again.endsAt).toBe(460_000);
		expect(timerDone(again, 400_000)).toBe(false);
	});

	it('counts up instead, switched any time, without jumping back for a minute more', () => {
		// 5 min, started at 0: at 2 min, 3:00 left, or 2:00 gone counting up.
		expect(timerClock(t0, 120_000)).toBe('3:00');
		const up = flipTimer(t0);
		expect(timerClock(up, 120_000)).toBe('2:00');
		expect(timerClock(flipTimer(up), 120_000)).toBe('3:00');
		expect(timerGone(addMinute(up, 120_000), 120_000)).toBe(120_000);
		expect(timerGone(pauseTimer(up, 120_000), 999_000)).toBe(120_000);
		expect(timerGone(restartTimer(addMinute(up, 120_000), 200_000), 230_000)).toBe(30_000);
		expect(restartTimer(up, 0).up).toBe(true);
	});

	it('rings again once moved', () => {
		expect(ringKey(addMinute(t0, 400_000))).not.toBe(ringKey(t0));
	});
});

describe('pausing the cook', () => {
	// Started at 0; Soup ends at 5 min, Rice paused on its own with 1 min left, Pasta already done.
	const soup = { id: 1, minutes: 5, endsAt: 300_000, name: 'Soup' };
	const rice = { id: 2, minutes: 3, endsAt: 0, name: 'Rice', pausedLeft: 60_000 };
	const pasta = { id: 3, minutes: 1, endsAt: 60_000, name: 'Pasta' };
	const cook = { startedAt: 0, pausedAt: null, held: [], timers: [soup, rice, pasta] };

	it('stops the clock, and leaves the pause out once it goes on', () => {
		const paused = pauseCook(cook, 120_000, false);
		expect(cookedFor(paused, 600_000)).toBe(120_000);
		const going = resumeCook(paused, 180_000);
		expect(going).toMatchObject({ pausedAt: null, held: [] });
		expect(cookedFor(going, 240_000)).toBe(180_000);
	});

	it('keeps the timers going unless asked', () => {
		expect(pauseCook(cook, 120_000, false).timers).toEqual(cook.timers);
	});

	it('pauses the running timers with it, and starts only those again', () => {
		const paused = pauseCook(cook, 120_000, true);
		expect(paused.held).toEqual([1]);
		expect(timerLeft(paused.timers[0], 500_000)).toBe(180_000);
		const going = resumeCook(paused, 200_000);
		expect(going.timers[0]).toMatchObject({ endsAt: 380_000, pausedLeft: null });
		// Paused on its own: stays paused.
		expect(going.timers[1]).toEqual(rice);
	});
});
