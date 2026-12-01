// Events: the calendar's range, saving and deleting, who they're for, privacy, special days, checklists,
// changes waiting for iCloud or Google, time-to-leave alerts and travel times.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { addDays, dayKey, deviceZone } from '../dates';
import type { PackList } from '../../../../shared/packLists.ts';
import type { EventAlert } from '../../../../shared/eventAlerts.ts';
import type { EventInput, CalEvent, LeaveAlert, ChecklistItem, OutboxStatus, Visibility } from '../types';
import { showNow, putBack, newId, REFRESH_MS, keys, askLive } from './shared';

/** Events overlapping the `days` local days starting at `from`. */
export function useRangeEvents(from: Date, days: number) {
	return useQuery({
		queryKey: keys.range(from, days),
		queryFn: () => {
			const to = addDays(from, days);
			return api.events(from, to, dayKey(from), dayKey(to));
		},
		refetchInterval: REFRESH_MS,
		// Keep showing the old range while the next one loads, so paging doesn't flash empty.
		placeholderData: keepPreviousData,
	});
}

/**
 * While `on` and the page is in sight: the events on screen are fetched again as soon as the server says
 * anything they show changed (a Google calendar the moment Google tells Sprig, another device's edit),
 * instead of at the next minute's refresh, which carries on regardless.
 */
export function useLiveEvents(on: boolean) {
	const qc = useQueryClient();
	const [inSight, setInSight] = useState(() => document.visibilityState === 'visible');
	useEffect(() => {
		const look = () => setInSight(document.visibilityState === 'visible');
		document.addEventListener('visibilitychange', look);
		return () => document.removeEventListener('visibilitychange', look);
	}, []);
	useEffect(() => {
		if (!on || !inSight) return;
		const stop = new AbortController();
		let seen: string | null = null;
		void askLive(stop.signal, api.liveEvents, ({ stamp }) => {
			// The first answer is how things are now; after that, a new one means they changed.
			if (seen !== null && stamp !== seen) void qc.invalidateQueries({ queryKey: keys.events });
			seen = stamp;
		});
		return () => stop.abort();
	}, [on, inSight, qc]);
}

/** "Time to leave" alerts; checked often so the wall shows one on time. */
export function useAlerts() {
	return useQuery({ queryKey: ['alerts'], queryFn: api.alerts, refetchInterval: 30_000 });
}

export function useAlertActions() {
	const qc = useQueryClient();
	const refresh = () => qc.invalidateQueries({ queryKey: ['alerts'] });
	const gone = (id: string) =>
		showNow(qc, [{ key: ['alerts'], apply: (list: LeaveAlert[]) => list.filter((x) => x.id !== id) }]);
	return {
		add: useMutation({
			mutationFn: ({ eventId, minutesBefore }: { eventId: string; minutesBefore: number }) =>
				api.addAlert(eventId, minutesBefore),
			onSettled: refresh,
		}),
		dismiss: useMutation({
			mutationFn: (id: string) => api.dismissAlert(id),
			onMutate: (id) => gone(id),
			onError: putBack(qc),
			onSettled: refresh,
		}),
		cancel: useMutation({
			mutationFn: (id: string) => api.cancelAlert(id),
			onMutate: (id) => gone(id),
			onError: putBack(qc),
			onSettled: refresh,
		}),
	};
}

/** A new event as it's shown until it's saved: every part of one, as the pages count on them. */
export const shownNew = (input: EventInput): CalEvent => ({
	id: newId('event'),
	calendarId: input.calendarId ?? 'local',
	memberIds: input.memberIds ?? [],
	title: input.title,
	allDay: input.allDay,
	start: input.start,
	end: input.end,
	syncState: input.calendarId && input.calendarId !== 'local' ? 'pending_create' : 'synced',
	timeZone: input.timeZone ?? null,
	location: input.location ?? null,
	repeats: !!input.repeat,
	repeat: input.repeat ?? null,
	visibility: input.visibility ?? 'everyone',
	special: !!input.special,
	notes: input.notes ?? null,
	photoUrl: null,
	// Its list has its ids once it's saved.
	checklist: [],
	planKey: '',
});

export function useSaveEvent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, input }: { id?: string; input: EventInput }) =>
			id ? api.updateEvent(id, input) : api.addEvent(input),
		onMutate: ({ id, input }) => {
			const {
				scope: _scope,
				calendarId: _calendarId,
				reminders: _reminders,
				checklist: _checklist,
				alert: _alert,
				repeat: _repeat,
				...details
			} = input;
			return showNow(qc, [
				{
					key: keys.events,
					apply: (list: CalEvent[]) =>
						id
							? list.map((e) =>
									e.id === id
										? {
												...e,
												...details,
												location: details.location ?? null,
												syncState: e.calendarId === 'local' ? e.syncState : 'pending_update',
											}
										: e,
								)
							: [...list, shownNew(input)],
				},
			]);
		},
		onError: putBack(qc),
		// An iCloud or Google event's edit also changes what's waiting to be sent.
		// A new one can bring reminders and an alert.
		onSettled: () =>
			Promise.all([
				qc.invalidateQueries({ queryKey: keys.events }),
				qc.invalidateQueries({ queryKey: ['outbox'] }),
				qc.invalidateQueries({ queryKey: keys.specialReminders }),
				qc.invalidateQueries({ queryKey: keys.eventAlerts }),
			]),
	});
}

export function useSetPeople() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, memberIds }: { id: string; memberIds: string[] }) => api.setPeople(id, memberIds),
		onMutate: ({ id, memberIds }) =>
			showNow(qc, [
				{ key: keys.events, apply: (list: CalEvent[]) => list.map((e) => (e.id === id ? { ...e, memberIds } : e)) },
			]),
		onError: putBack(qc),
		onSettled: () => qc.invalidateQueries({ queryKey: keys.events }),
	});
}

/** Who sees an event (every repeat of it): everyone, busy or private. */
export function useSetVisibility() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, visibility }: { id: string; visibility: Visibility }) => api.setVisibility(id, visibility),
		onMutate: ({ id, visibility }) =>
			showNow(qc, [
				{ key: keys.events, apply: (list: CalEvent[]) => list.map((e) => (e.id === id ? { ...e, visibility } : e)) },
			]),
		onError: putBack(qc),
		onSettled: () => qc.invalidateQueries({ queryKey: keys.events }),
	});
}

/** Marking an event special (a countdown on kid mode's Today), or not. */
export function useSetSpecial() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, special }: { id: string; special: boolean }) => api.setSpecial(id, special),
		onMutate: ({ id, special }) =>
			showNow(qc, [
				{ key: keys.events, apply: (list: CalEvent[]) => list.map((e) => (e.id === id ? { ...e, special } : e)) },
			]),
		onError: putBack(qc),
		onSettled: () => qc.invalidateQueries({ queryKey: keys.events }),
	});
}

/** One change to an event's list, and the list as it is right after. */
export type ListChange = { id: string; items: ChecklistItem[] } & (
	| { kind: 'add'; add: Pick<ChecklistItem, 'title' | 'picture'>[] }
	| { kind: 'change'; itemId: string; patch: { title?: string; picture?: string | null } }
	| { kind: 'remove'; itemId: string }
	| { kind: 'tick'; itemId: string; done: boolean }
);

/** Changes to an event's list (every repeat of it), one thing at a time, sent in the order they're made. */
export function useChangeEventList() {
	const qc = useQueryClient();
	return useMutation({
		scope: { id: 'event-list' },
		mutationFn: (c: ListChange) =>
			c.kind === 'add'
				? api.addToChecklist(
						c.id,
						c.add.map(({ title, picture }) => ({ title, picture })),
					)
				: c.kind === 'change'
					? api.changeChecklistItem(c.id, c.itemId, c.patch)
					: c.kind === 'remove'
						? api.removeChecklistItem(c.id, c.itemId)
						: api.tickChecklist(c.id, c.itemId, c.done),
		onMutate: ({ id, items }) =>
			showNow(qc, [
				{
					key: keys.events,
					apply: (list: CalEvent[]) => list.map((e) => (e.id === id ? { ...e, checklist: items } : e)),
				},
			]),
		onError: putBack(qc),
		onSettled: () => qc.invalidateQueries({ queryKey: keys.events }),
	});
}

/** Ticking a thing to bring, for this time the event happens. */
export function useTickChecklist() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, itemId, done }: { id: string; itemId: string; done: boolean }) =>
			api.tickChecklist(id, itemId, done),
		onMutate: ({ id, itemId, done }) =>
			showNow(qc, [
				{
					key: keys.events,
					apply: (list: CalEvent[]) =>
						list.map((e) =>
							e.id === id ? { ...e, checklist: e.checklist.map((x) => (x.id === itemId ? { ...x, done } : x)) } : e,
						),
				},
			]),
		onError: putBack(qc),
		onSettled: () => qc.invalidateQueries({ queryKey: keys.events }),
	});
}

/** The events you're to pack for now; looked at again every minute, as reminders come and events start. */
export function useToPack(enabled = true) {
	return useQuery({
		queryKey: keys.toPack,
		queryFn: () => api.toPack(deviceZone()),
		enabled,
		refetchInterval: REFRESH_MS,
	});
}

/** Putting one away until later, and back (Undo). */
export function usePackLater() {
	const qc = useQueryClient();
	const refresh = () => qc.invalidateQueries({ queryKey: keys.toPack });
	return {
		// Not fetched again: it stays where it was, saying when it's back, until Today's left.
		later: useMutation({ mutationFn: (id: string) => api.packLater(id, deviceZone()) }),
		now: useMutation({ mutationFn: api.packNow, onSettled: refresh }),
	};
}

/** Saved pack lists (server/packLists.ts). */
export function usePackLists(enabled = true) {
	return useQuery({ queryKey: keys.packLists, queryFn: api.packLists, enabled });
}

/** Saving, changing and deleting them; one with words may have joined some events, so those are fetched again. */
export function useChangePackLists() {
	const qc = useQueryClient();
	const onSuccess = (lists: PackList[]) => {
		qc.setQueryData(keys.packLists, lists);
		return qc.invalidateQueries({ queryKey: keys.events });
	};
	return {
		save: useMutation({ mutationFn: api.savePackList, onSuccess }),
		change: useMutation({ mutationFn: api.changePackList, onSuccess }),
		remove: useMutation({ mutationFn: api.deletePackList, onSuccess }),
	};
}

/** Undo for deleting an iCloud event (before the delete is sent). */
export function useRestoreEvent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: (id: string) => api.restoreEvent(id),
		onSettled: () => qc.invalidateQueries({ queryKey: keys.events }),
	});
}

/** Wall edits waiting for iCloud and conflicts to settle; checked often, and after every edit. */
export function useOutbox() {
	return useQuery({ queryKey: ['outbox'], queryFn: api.outbox, refetchInterval: 20_000 });
}

export function useResolveConflict() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, keep }: { id: number; keep: 'mine' | 'theirs' }) => api.resolveConflict(id, keep),
		onMutate: ({ id }) =>
			showNow(qc, [
				{ key: ['outbox'], apply: (o: OutboxStatus) => ({ ...o, conflicts: o.conflicts.filter((c) => c.id !== id) }) },
			]),
		onError: putBack(qc),
		onSuccess: (status) => qc.setQueryData(['outbox'], status),
		onSettled: () => qc.invalidateQueries({ queryKey: keys.events }),
	});
}

export function useDeleteEvent() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, scope, undo }: { id: string; scope?: 'one' | 'all'; undo?: boolean }) =>
			api.removeEvent(id, scope, undo),
		onMutate: ({ id, scope }) =>
			showNow(qc, [
				{
					key: keys.events,
					apply: (list: CalEvent[]) => {
						const gone = list.find((e) => e.id === id);
						// Every day of a repeating event: the others with its title in the same calendar go too.
						return list.filter(
							(e) =>
								e.id !== id &&
								!(
									scope === 'all' &&
									gone?.repeats &&
									e.repeats &&
									e.calendarId === gone.calendarId &&
									e.title === gone.title
								),
						);
					},
				},
			]),
		onError: putBack(qc),
		// An iCloud or Google event's edit also changes what's waiting to be sent.
		onSettled: () =>
			Promise.all([qc.invalidateQueries({ queryKey: keys.events }), qc.invalidateQueries({ queryKey: ['outbox'] })]),
	});
}

/**
 * Drive minutes from home to each of today's events still to come that has an address, by event id
 * (for the screen saver; the server keeps the answers, so this is cheap). Empty without a Google
 * Maps key or a home address.
 */
export function useTravelTimes(eventIds: string[]) {
	// Keyed by the events shown, so a new or changed event is timed straight away.
	return useQuery({
		queryKey: ['travelTimes', eventIds.join(',')],
		queryFn: api.travelTimes,
		refetchInterval: 10 * 60_000,
		staleTime: 5 * 60_000,
		retry: false,
		placeholderData: keepPreviousData,
	});
}

/** How an iCloud or Google event repeats, asked of its calendar when the form opens. */
export function useEventRule(id: string | undefined) {
	return useQuery({
		queryKey: ['eventRule', id],
		queryFn: () => api.eventRule(id!),
		enabled: !!id,
		retry: 1,
		staleTime: 0,
		gcTime: 0,
		refetchInterval: false,
		refetchOnWindowFocus: false,
	});
}

/** Your alerts on events (server/eventAlerts.ts): how long before each, by its planKey. */
export function useEventAlerts(enabled = true) {
	return useQuery({ queryKey: keys.eventAlerts, queryFn: api.eventAlerts, enabled });
}

/** One change to your alerts on an event, every time it repeats: a null `was` adds one, null `minutes` takes it off. */
export function useSetEventAlert() {
	const qc = useQueryClient();
	return useMutation({
		mutationFn: ({ id, was, minutes }: { id: string; key: string; was: number | null; minutes: number | null }) =>
			api.setEventAlert(id, { was, minutes }),
		onMutate: ({ key, was, minutes }) =>
			showNow(qc, [
				{
					key: keys.eventAlerts,
					apply: (list: EventAlert[]) => [
						...list.filter((a) => a.key !== key || (a.minutes !== was && a.minutes !== minutes)),
						...(minutes === null ? [] : [{ key, minutes }]),
					],
				},
			]),
		onError: putBack(qc),
		onSettled: () => qc.invalidateQueries({ queryKey: keys.eventAlerts }),
	});
}
