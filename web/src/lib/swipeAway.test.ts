import { describe, expect, it } from 'vitest';
import { sentAway } from './swipeAway';

describe('sentAway', () => {
	it('goes when dragged over a third of its width, either way', () => {
		expect(sentAway(130, 300, 2000)).toBe(true);
		expect(sentAway(-130, 300, 2000)).toBe(true);
	});
	it('goes on a quick flick', () => expect(sentAway(50, 300, 80)).toBe(true));
	it('springs back from a short slow drag, or a tap that slipped', () => {
		expect(sentAway(60, 300, 800)).toBe(false);
		expect(sentAway(12, 300, 5)).toBe(false);
	});
});
