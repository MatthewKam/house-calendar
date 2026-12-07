import type { FastifyRequest } from 'fastify';
import { ZONE_HEADER } from '../shared/limits.ts';

// "Today" for a daily limit is the family's own day, midnight to midnight where they are: the app says its
// time zone in a header (shared/limits.ts). Without one (an older app), it's UTC's day.

const realZone = (tz: string) => {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: tz });
		return true;
	} catch {
		return false;
	}
};

/** The request's time zone, else UTC. */
export function zoneOf(req: FastifyRequest): string {
	const said = req.headers[ZONE_HEADER];
	const tz = typeof said === 'string' ? said.trim() : '';
	return tz && tz.length < 64 && realZone(tz) ? tz : 'UTC';
}

/** How far `tz`'s clock is ahead of UTC at `at`, in ms. */
function offset(at: number, tz: string) {
	const p = Object.fromEntries(
		new Intl.DateTimeFormat('en-US', {
			timeZone: tz,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
			second: 'numeric',
		})
			.formatToParts(at)
			.map((x) => [x.type, Number(x.value)]),
	);
	return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
}

/** When today began in `tz`, as an ISO time. */
export function midnightIn(tz: string, now = Date.now()): string {
	const local = new Date(now + offset(now, tz));
	const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
	// Midnight's own offset (a clock change can fall between it and now).
	let at = midnight - offset(midnight, tz);
	at = midnight - offset(at, tz);
	return new Date(at).toISOString();
}

/** When the request's day began. */
export const todayOf = (req: FastifyRequest) => midnightIn(zoneOf(req));

/** Old enough to forget: no zone's today began before this. */
export const TWO_DAYS_MS = 2 * 86_400_000;
