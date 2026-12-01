import { useRef, useState } from 'react';
import { newId, useChangeEventList, type ListChange } from '../../lib/queries';
import type { CalEvent, ChecklistItem } from '../../lib/types';
import type { EventList } from './EventChecklist';

type Change = ListChange extends infer C ? (C extends ListChange ? Omit<C, 'id' | 'items'> : never) : never;

/**
 * A saved event's list, for as long as its sheet's open (the sheet has the event as it was when it opened):
 * each change shows straight away and saves by itself, and what others added comes back with it.
 */
export function useEventList(event: CalEvent | undefined): EventList {
	const save = useChangeEventList();
	const [items, setItems] = useState<ChecklistItem[]>(event?.checklist ?? []);
	// As of the last change, even one made in this same moment (a box left by tapping another thing).
	const now = useRef(items);
	// As the server last had it, to go back to.
	const good = useRef(items);
	const show = (next: ChecklistItem[]) => {
		now.current = next;
		setItems(next);
	};
	const send = (next: ChecklistItem[], change: Change) => {
		if (!event) return;
		show(next);
		// (Only the last one's answer is shown: an earlier one's doesn't have what came after it.)
		save.mutate({ id: event.id, items: next, ...change } as ListChange, {
			onSuccess: (e) => {
				good.current = e.checklist;
				show(e.checklist);
			},
			onError: () => show(good.current),
		});
	};
	return {
		items,
		add: (add) =>
			send([...now.current, ...add.map((x) => ({ ...x, id: newId('new'), done: false }))], { kind: 'add', add }),
		change: (itemId, patch) =>
			send(
				now.current.map((x) => (x.id === itemId ? { ...x, ...patch } : x)),
				{ kind: 'change', itemId, patch },
			),
		remove: (itemId) =>
			send(
				now.current.filter((x) => x.id !== itemId),
				{ kind: 'remove', itemId },
			),
		tick: (itemId, done) =>
			send(
				now.current.map((x) => (x.id === itemId ? { ...x, done } : x)),
				{ kind: 'tick', itemId, done },
			),
	};
}
