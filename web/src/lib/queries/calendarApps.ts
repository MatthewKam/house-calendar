// Other apps synced into the calendar (Settings → Calendars → Apps).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { keys } from './shared';
import type { AppPatch } from '../../../../shared/calendarApps.ts';

export function useCalendarApps(enabled = true) {
	return useQuery({ queryKey: keys.calendarApps, queryFn: api.calendarApps, refetchInterval: 30_000, enabled });
}

/** Its calendar and events come, change or go with it. */
function useAppsChanged() {
	const qc = useQueryClient();
	return () =>
		Promise.all([keys.calendarApps, keys.calendars, keys.events].map((queryKey) => qc.invalidateQueries({ queryKey })));
}

/** Their problems show in the sheet they're asked from. */
const meta = { inline: true };

export const useCheckApp = () => useMutation({ mutationFn: api.checkCalendarApp, meta });

export function useAddApp() {
	const changed = useAppsChanged();
	return useMutation({ mutationFn: api.addCalendarApp, onSuccess: changed, meta });
}

export function useChangeApp() {
	const changed = useAppsChanged();
	return useMutation({
		mutationFn: ({ id, patch }: { id: string; patch: AppPatch }) => api.changeCalendarApp(id, patch),
		onSuccess: changed,
		meta,
	});
}

export function useRemoveApp() {
	const changed = useAppsChanged();
	return useMutation({ mutationFn: api.removeCalendarApp, onSettled: changed, meta });
}
