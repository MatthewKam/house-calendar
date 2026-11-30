import { useSyncExternalStore } from 'react';

// How each linked list's sync with Reminders is going on this phone, as the app tells it
// (ios/App/App/PhoneReminders.swift): syncing, then done or failed for a moment, then nothing.

export type SyncStatus = { at: 'syncing' } | { at: 'done' } | { at: 'failed'; why: string };

/** How long ✓ (or what went wrong) stays. */
export const SHOW_MS = 4_000;
/** Syncing shows at least this long, so it's seen. */
export const SEEN_MS = 700;
/** Nothing heard for this long (iOS paused Sprig midway, say): it isn't still going. */
export const LOST_MS = 60_000;

const now = new Map<string, SyncStatus & { since: number }>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const watchers = new Set<() => void>();

function show(listId: string, status: SyncStatus | null, next?: () => void, ms = 0) {
	if (status) now.set(listId, { ...status, since: Date.now() });
	else now.delete(listId);
	clearTimeout(timers.get(listId));
	if (next) timers.set(listId, setTimeout(next, ms));
	watchers.forEach((w) => w());
}
const clear = (id: string) => show(id, null);

/**
 * A sync began. One that begins by itself right after another (the phone noticing what was just saved)
 * leaves the ✓ there; `asked`: someone tapped for it, so it always shows.
 */
export function syncing(listIds: string[], asked = false) {
	for (const id of listIds) {
		const was = now.get(id);
		if (was?.at === 'syncing' || (was?.at === 'done' && !asked)) continue;
		show(id, { at: 'syncing' }, () => failed([id], 'It took too long. Try again in a minute.'), LOST_MS);
	}
}

function finish(id: string, status: SyncStatus) {
	const was = now.get(id);
	const wait = was?.at === 'syncing' ? SEEN_MS - (Date.now() - was.since) : 0;
	const end = () => show(id, status, () => clear(id), SHOW_MS);
	if (wait <= 0) return end();
	clearTimeout(timers.get(id));
	timers.set(id, setTimeout(end, wait));
}

export const synced = (listIds: string[]) => listIds.forEach((id) => finish(id, { at: 'done' }));
export const failed = (listIds: string[], why: string) => listIds.forEach((id) => finish(id, { at: 'failed', why }));

export const syncStatus = (listId: string): SyncStatus | null => now.get(listId) ?? null;

const watch = (w: () => void) => {
	watchers.add(w);
	return () => void watchers.delete(w);
};
/** How this list's sync is going now; null: nothing to say. */
export const useSyncStatus = (listId: string) => useSyncExternalStore(watch, () => syncStatus(listId));
