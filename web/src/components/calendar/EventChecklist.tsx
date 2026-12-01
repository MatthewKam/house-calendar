import { useState } from 'react';
import { suggestIcon } from '../../lib/emoji';
import { useSetChecklist, useTickChecklist } from '../../lib/queries';
import type { CalEvent, ChecklistItem } from '../../lib/types';
import Checklist from '../ui/Checklist';
import PackLists from './PackLists';

/** Pictures to start from: what goes in a bag for a class, a game or a trip. */
const BRING_ICONS = [
	'🎒',
	'🎁',
	'💌',
	'🥋',
	'👕',
	'👖',
	'🩳',
	'👟',
	'🧦',
	'🧥',
	'🧢',
	'💧',
	'🥨',
	'🍎',
	'🧴',
	'🥽',
	'🩴',
	'📚',
	'✏️',
	'⚽',
	'🩹',
	'💊',
];

/** "3 of 4 done", or "All done". */
export const listDone = (list: ChecklistItem[]) => {
	const done = list.filter((x) => x.done).length;
	return done === list.length ? 'All done' : `${done} of ${list.length} done`;
};

/**
 * An event's list (what to bring, a gift to buy): tick things off for this time (anyone can), or (not locked) change the
 * list, which is the same every time it repeats. Saves straight away, apart from the event's own Save.
 */
export default function EventChecklist({
	event,
	locked,
	heading,
}: {
	event: CalEvent;
	locked?: boolean;
	/** In a box with its reminders (EventReminders), under this heading. */
	heading?: string;
}) {
	const tick = useTickChecklist();
	const save = useSetChecklist();
	// The sheet was opened with the event as it was then: the list as it is now is kept here.
	const [list, setList] = useState(event.checklist);
	const saveList = (items: ChecklistItem[]) => {
		setList(items);
		// The saved list has the new ones' ids, to tick them by.
		save.mutate(
			{ id: event.id, items },
			{ onSuccess: (saved) => setList(saved.checklist), onError: () => setList(list) },
		);
	};
	return (
		<Checklist
			label={heading ?? '☑️ List'}
			name="List"
			bare={!heading}
			flat={!!heading}
			items={list}
			count={listDone}
			editHint="Every time it repeats"
			footnote={`Ticks start fresh each time${event.repeats || event.calendarId !== 'local' ? ' it repeats' : ''}.`}
			locked={locked}
			busy={save.isPending}
			placeholder="Add an item, e.g. snack or gift"
			itemLabel="List item"
			icons={BRING_ICONS}
			onTick={(x, done) => {
				setList(list.map((y) => (y.id === x.id ? { ...y, done } : y)));
				tick.mutate({ id: event.id, itemId: x.id, done }, { onError: () => setList(list) });
			}}
			onSave={saveList}
			extra={!locked && <PackLists items={list} busy={save.isPending} onUse={saveList} />}
		/>
	);
}

/** A new event's list, kept in its form until it's saved. `onDraft`: what's being typed, not saved yet. */
export function NewEventChecklist({
	heading,
	items,
	onChange,
	onDraft,
}: {
	heading: string;
	items: ChecklistItem[];
	onChange: (items: ChecklistItem[]) => void;
	onDraft: (items: ChecklistItem[] | null) => void;
}) {
	return (
		<Checklist
			label={heading}
			name="List"
			flat
			items={items}
			count={() => ''}
			editHint=""
			placeholder="Add an item, e.g. snack or gift"
			itemLabel="List item"
			icons={BRING_ICONS}
			onSave={onChange}
			onDraft={onDraft}
			extra={<PackLists items={items} busy={false} onUse={onChange} />}
		/>
	);
}

/** A picture for a thing to bring: its own, or a guess from its name, or a bag. */
export const bringPicture = (x: ChecklistItem) => x.picture ?? suggestIcon(x.title) ?? '🎒';
