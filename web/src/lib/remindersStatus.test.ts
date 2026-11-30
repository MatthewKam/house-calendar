import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { failed, LOST_MS, SEEN_MS, SHOW_MS, synced, syncing, syncStatus } from './remindersStatus';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
	vi.runAllTimers();
	vi.useRealTimers();
});
const at = (id = 'a') => syncStatus(id)?.at ?? null;

it('shows syncing long enough to be seen, then done, then nothing', () => {
	syncing(['a']);
	synced(['a']);
	expect(at()).toBe('syncing');
	vi.advanceTimersByTime(SEEN_MS);
	expect(at()).toBe('done');
	expect(at('b')).toBeNull();
	vi.advanceTimersByTime(SHOW_MS);
	expect(at()).toBeNull();
});

it('keeps the ✓ when another sync begins by itself, but not when asked for', () => {
	syncing(['a']);
	vi.advanceTimersByTime(SEEN_MS);
	synced(['a']);
	syncing(['a']);
	expect(at()).toBe('done');
	syncing(['a'], true);
	expect(at()).toBe('syncing');
});

it('says what went wrong, and gives up when nothing is heard', () => {
	syncing(['a']);
	vi.advanceTimersByTime(SEEN_MS);
	failed(['a'], 'No internet');
	expect(syncStatus('a')).toMatchObject({ at: 'failed', why: 'No internet' });
	vi.advanceTimersByTime(SHOW_MS);
	syncing(['a']);
	vi.advanceTimersByTime(LOST_MS);
	expect(at()).toBe('failed');
	vi.advanceTimersByTime(SHOW_MS);
	expect(at()).toBeNull();
});
