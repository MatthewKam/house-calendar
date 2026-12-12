import { describe, expect, it } from 'vitest';
import { addMinute, lengthWords, pauseTimer, restartTimer, resumeTimer, ringKey, timerDone, timerLeft } from './cook';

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

	it('rings again once moved', () => {
		expect(ringKey(addMinute(t0, 400_000))).not.toBe(ringKey(t0));
	});
});
