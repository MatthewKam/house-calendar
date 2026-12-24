import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './api';
import { setAppBadge } from './native';
import { NO_BADGES, type Badges } from '../../../shared/badges.ts';

// Badges (server/badges.ts): a grown-up's reminders that have gone off and wait for them. Each shows on the
// tab where it's dealt with (Lists, Tasks, Today) and all of them on the iPhone app's icon; the server also
// sends the icon's number with alerts, and when it changes while Sprig is closed.

const KEY = ['badges'];
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** `on`: a grown-up signed in, not in kid mode or on the wall (who have none). */
export function useBadges(on: boolean): Badges {
	const qc = useQueryClient();
	const { data } = useQuery({
		queryKey: KEY,
		queryFn: () => api.badges(zone()),
		enabled: on,
		refetchInterval: 30_000,
	});
	// Any change (ticked, done, a reminder moved): count again.
	useEffect(() => {
		if (!on) return;
		return qc.getMutationCache().subscribe((e) => {
			if (e.type === 'updated' && e.action.type === 'success') void qc.invalidateQueries({ queryKey: KEY });
		});
	}, [on, qc]);
	const badges = (on && data) || NO_BADGES;
	useEffect(() => {
		if (!on || !data) return;
		void setAppBadge(data.total).catch(() => {});
	}, [on, data]);
	return badges;
}

/**
 * Notes these events seen (shown on Today, or opened) when any of them is counted, so their badge goes.
 * `on`: only while they're really in view.
 */
export function useSeeEvents(eventIds: string[], on = true) {
	const qc = useQueryClient();
	const { data } = useQuery({ queryKey: KEY, queryFn: () => api.badges(zone()), enabled: false });
	const sending = useRef(new Set<string>());
	const counted = data?.events ?? [];
	const seen = on ? eventIds.filter((id) => counted.includes(id) && !sending.current.has(id)) : [];
	const key = seen.join(',');
	useEffect(() => {
		if (!key) return;
		const ids = key.split(',');
		ids.forEach((id) => sending.current.add(id));
		// Gone from the badges straight away; the server's count follows.
		qc.setQueryData<Badges>(
			KEY,
			(b) => b && { ...b, events: b.events.filter((id) => !ids.includes(id)), total: b.total - ids.length },
		);
		void api
			.badgesSeen(ids)
			.catch(() => {})
			.finally(() => {
				ids.forEach((id) => sending.current.delete(id));
				void qc.invalidateQueries({ queryKey: KEY });
			});
	}, [key, qc]);
}
