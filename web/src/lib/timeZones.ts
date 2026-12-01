import { dayIn } from '../../../shared/days.ts';
import { atLocal } from '../../../shared/prepTimes.ts';
import { dayKey, deviceZone, hhmm, toInstant } from './dates';

// An event's time zone: times typed on its clock, and the list to pick another from.

/** `day` at `time` (HH:MM) on a zone's clock, as a UTC ISO instant. */
export function instantIn(day: string, time: string, zone: string) {
	if (zone === deviceZone()) return toInstant(day, time);
	const [h, m] = time.split(':').map(Number);
	return new Date(atLocal(day, h, zone, m)).toISOString();
}

/** The day (YYYY-MM-DD) and time (HH:MM) an instant is on a zone's clock. */
export function clockIn(iso: string, zone: string) {
	if (zone === deviceZone()) return { day: dayKey(new Date(iso)), time: hhmm(iso) };
	const time = new Intl.DateTimeFormat('en-GB', {
		timeZone: zone,
		hourCycle: 'h23',
		hour: '2-digit',
		minute: '2-digit',
	}).format(new Date(iso));
	return { day: dayIn(zone)(iso), time };
}

/** "Pacific Time". */
export function zoneName(zone: string) {
	const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longGeneric' }).formatToParts();
	return parts.find((p) => p.type === 'timeZoneName')?.value ?? zone;
}

export interface Zone {
	id: string;
	name: string;
	/** "Los Angeles". */
	city: string;
}

/** Cities whose zone still goes by an older name. */
const CITY: Record<string, string> = {
	'Asia/Calcutta': 'Kolkata',
	'Asia/Katmandu': 'Kathmandu',
	'Asia/Rangoon': 'Yangon',
	'Asia/Saigon': 'Ho Chi Minh City',
	'Europe/Kiev': 'Kyiv',
};
/** Listed first, under this device's own. */
const COMMON = [
	'America/Los_Angeles',
	'America/Denver',
	'America/Phoenix',
	'America/Chicago',
	'America/New_York',
	'America/Anchorage',
	'Pacific/Honolulu',
];
const zoneOf = (id: string): Zone => ({
	id,
	name: zoneName(id),
	city: CITY[id] ?? id.split('/').at(-1)!.replaceAll('_', ' '),
});

let all: Zone[] | null = null;
/** Every zone, the usual ones first (worked out once: there are hundreds). */
function everyZone() {
	if (all) return all;
	// Older browsers can't list them: the usual ones then.
	const ids = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
	const rest = ids.filter((id) => /^(Africa|America|Asia|Atlantic|Australia|Europe|Indian|Pacific)\//.test(id));
	all = [...new Set([...COMMON, ...rest])].map(zoneOf);
	return all;
}

const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The zones that match what's typed (a city, a name), this device's first; nothing typed: all of them. */
export function findZones(typed: string): Zone[] {
	const mine = deviceZone();
	const words = plain(typed).split(/\s+/).filter(Boolean);
	const list = [zoneOf(mine), ...everyZone().filter((z) => z.id !== mine)];
	return list.filter((z) => {
		const said = plain(`${z.name} ${z.city} ${z.id}`);
		return words.every((w) => said.includes(w));
	});
}
