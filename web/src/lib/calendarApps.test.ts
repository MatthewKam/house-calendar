import { describe, expect, it } from 'vitest';
import { AppKind } from '../../../shared/calendarApps.ts';
import { APPS, comingText, fromApp } from './calendarApps';

describe('calendar apps', () => {
	it('has steps for every kind the server takes', () => {
		expect(APPS.map((a) => a.id).sort()).toEqual([...AppKind.options].sort());
		for (const a of APPS) expect(a.steps.length).toBeGreaterThan(1);
	});
	it('counts what’s coming', () => {
		expect([0, 1, 24].map(comingText)).toEqual(['nothing coming up yet', '1 event coming up', '24 events coming up']);
	});
	it('says where an event is from', () => {
		expect(fromApp('Baseball', 'gamechanger')).toEqual({
			from: 'Baseball (GameChanger)',
			change: 'To change the event itself, use GameChanger.',
		});
		expect(fromApp('GameChanger', 'gamechanger').from).toBe('GameChanger');
		expect(fromApp('School', 'other').from).toBe('School');
		expect(fromApp('School', undefined).change).toMatch(/the app it comes from/);
	});
});
