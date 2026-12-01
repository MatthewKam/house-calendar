import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { LIST_FULL, MOST_ITEMS } from '../../../../shared/events.ts';
import { suggestIcon } from '../../lib/emoji';
import { feel } from '../../lib/haptics';
import { usePackLists } from '../../lib/queries';
import type { ChecklistItem } from '../../lib/types';
import { Button, IconButton } from '../ui/Button';
import { Input } from '../ui/Field';
import { ClockIcon } from '../ui/icons';
import IconPicker from '../ui/IconPicker';
import PackLists from './PackLists';
import s from './styles/EventChecklist.module.css';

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

/** A picture for a thing to bring: its own, or a guess from its name, or a bag. */
export const bringPicture = (x: ChecklistItem) => x.picture ?? suggestIcon(x.title) ?? '🎒';

/** Added, and not saved yet. */
export const isNew = (x: ChecklistItem) => x.id.startsWith('new-');

/** An event's list, and each way it changes: saved one at a time (useEventList), or kept in a new event's form. */
export interface EventList {
	items: ChecklistItem[];
	add: (items: Pick<ChecklistItem, 'title' | 'picture'>[]) => void;
	change: (id: string, patch: { title?: string; picture?: string | null }) => void;
	remove: (id: string) => void;
	/** Left out: nothing to tick yet (a new event's). */
	tick?: (id: string, done: boolean) => void;
}

/** When each thing's reminded of: its clock (Reminders.tsx). */
export interface Clocks {
	/** Its times, in words ("Alert 1 day before, 7:00 PM"). */
	times: (itemId: string) => string[];
	/** Nothing more can be set (the event's over): a clock only where there's a time to take off. */
	over: boolean;
	/** What its clock opens, under it. */
	open: (item: ChecklistItem, onDone: () => void) => ReactNode;
}

/**
 * An event's reminders: the things to bring or do for it. Tick one off for this time (anyone can), or (not
 * locked) tap its words to change it, or add another. Nothing here waits for a Save: what's typed counts
 * when it's left, the whole sheet closing too.
 */
export default function EventChecklist({
	list,
	locked,
	hint,
	footnote,
	onTyped,
	clocks,
}: {
	list: EventList;
	/** Left out: no reminders here (the wall, a kid's device). */
	clocks?: Clocks;
	locked?: boolean;
	/** Under the heading. */
	hint?: string;
	/** Under the items. */
	footnote?: string;
	/** A new event's form: told what's typed and not added yet, to save it too. */
	onTyped?: (title: string) => void;
}) {
	const { items } = list;
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<string | null>(null);
	const [clock, setClock] = useState<string | null>(null);
	const [more, setMore] = useState(false);
	const saved = usePackLists(!locked).data ?? [];
	const full = items.length >= MOST_ITEMS;
	if (locked && !items.length) return null;
	return (
		<div className={s.list}>
			<div className={s.head}>
				<h3 className={s.heading}>Reminders</h3>
				{items.length > 0 && list.tick && <span className={s.hint}>{listDone(items)}</span>}
				{!locked && (saved.length > 0 || items.length > 0) && (
					<IconButton
						className={s.more}
						label="Saved lists"
						icon="⋯"
						aria-expanded={more}
						onClick={() => setMore(!more)}
					/>
				)}
			</div>
			{hint && <p className={s.hint}>{hint}</p>}
			{more && <PackLists items={items} busy={items.some(isNew) && !!list.tick} onUse={list.add} />}
			{items.length > 0 && (
				<ul className={s.items}>
					{items.map((x) =>
						editing === x.id && !locked ? (
							<EditItem key={x.id} item={x} list={list} onDone={() => setEditing(null)} />
						) : (
							<li key={x.id} className={`${s.item} ${x.done ? s.done : ''}`}>
								{/* A new event's: nothing to tick yet, so just the circle. */}
								<button
									type="button"
									className={s.tickButton}
									aria-label={x.title}
									aria-pressed={x.done}
									disabled={!list.tick || isNew(x)}
									onClick={() => {
										feel(x.done ? 'select' : 'done');
										list.tick?.(x.id, !x.done);
									}}
								>
									<span className={s.circle} aria-hidden="true">
										{x.done ? '✓' : ''}
									</span>
								</button>
								<div className={s.body}>
									<div className={s.line}>
										{locked ? (
											<span className={s.words}>
												<Words item={x} />
											</span>
										) : (
											<button
												type="button"
												className={s.words}
												aria-label={`Change ${x.title}`}
												disabled={!!list.tick && isNew(x)}
												onClick={() => setEditing(x.id)}
											>
												<Words item={x} />
											</button>
										)}
										{clocks && (!clocks.over || clocks.times(x.id).length > 0) && (
											<IconButton
												label={`When to be reminded: ${x.title}`}
												icon={<ClockIcon />}
												className={clocks.times(x.id).length ? s.clockOn : undefined}
												aria-expanded={clock === x.id}
												// Once it's saved, its times can be.
												disabled={!!list.tick && isNew(x)}
												onClick={() => setClock(clock === x.id ? null : x.id)}
											/>
										)}
									</div>
									{clock !== x.id &&
										clocks?.times(x.id).map((t) => (
											<span key={t} className={s.time}>
												{t}
											</span>
										))}
									{clock === x.id && clocks?.open(x, () => setClock(null))}
								</div>
							</li>
						),
					)}
				</ul>
			)}
			{footnote && items.length > 0 && <p className={s.hint}>{footnote}</p>}
			{!locked &&
				(full ? (
					<p className={s.hint}>{LIST_FULL}</p>
				) : adding ? (
					<AddItem onAdd={(x) => list.add([x])} onTyped={onTyped} onDone={() => setAdding(false)} />
				) : (
					<Button variant="link" icon="+" className={s.add} onClick={() => setAdding(true)}>
						Add a reminder
					</Button>
				))}
		</div>
	);
}

/** Its picture, if it has one (lighter: guessed from its name), and its words. */
function Words({ item }: { item: ChecklistItem }) {
	const picture = item.picture ?? suggestIcon(item.title);
	return (
		<>
			{picture && (
				<span className={item.picture ? s.picture : `${s.picture} ${s.guess}`} aria-hidden="true">
					{picture}
				</span>
			)}
			<span className={s.title}>{item.title}</span>
		</>
	);
}

/** Runs `save` when this goes away too (the sheet closed by its ×, Escape or a tap outside). */
export function useOnLeave(save: () => void) {
	const latest = useRef(save);
	latest.current = save;
	useEffect(() => () => latest.current(), []);
}

/** The row to add one: Enter adds it and waits for the next. */
function AddItem({
	onAdd,
	onTyped,
	onDone,
}: {
	onAdd: (item: Pick<ChecklistItem, 'title' | 'picture'>) => void;
	onTyped?: (title: string) => void;
	onDone: () => void;
}) {
	const [typed, setTyped] = useState('');
	const type = (words: string) => {
		setTyped(words);
		onTyped?.(words.trim());
	};
	const add = () => {
		const title = typed.trim();
		if (!title) return;
		onAdd({ title, picture: suggestIcon(title) });
		type('');
	};
	// (A new event's form saves what's typed itself.)
	useOnLeave(() => !onTyped && add());
	const onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
		// Not the form it may sit in.
		e.preventDefault();
		if (typed.trim()) add();
		else onDone();
	};
	return (
		<div className={s.row}>
			<Input
				className={s.input}
				value={typed}
				maxLength={80}
				autoFocus
				placeholder="Bring a gift"
				aria-label="Add a reminder"
				onChange={(e) => type(e.target.value)}
				onKeyDown={onKey}
				onBlur={add}
			/>
			<Button onClick={() => (typed.trim() ? add() : onDone())}>{typed.trim() ? 'Add' : 'Done'}</Button>
		</div>
	);
}

/** One being changed: its picture, its words, and taking it off. */
function EditItem({ item, list, onDone }: { item: ChecklistItem; list: EventList; onDone: () => void }) {
	const [title, setTitle] = useState(item.title);
	const [picking, setPicking] = useState(false);
	const saved = useRef(item.title);
	const removed = useRef(false);
	const save = () => {
		const words = title.trim();
		if (removed.current || !words || words === saved.current) return;
		saved.current = words;
		list.change(item.id, { title: words });
	};
	useOnLeave(save);
	const guess = suggestIcon(title);
	return (
		<li className={s.row}>
			<button
				type="button"
				className={s.pick}
				aria-label={`Picture for ${item.title}`}
				onClick={() => setPicking(!picking)}
			>
				{item.picture ?? (guess ? <span className={s.guess}>{guess}</span> : '+')}
			</button>
			<Input
				className={s.input}
				value={title}
				maxLength={80}
				autoFocus
				aria-label="Reminder"
				onChange={(e) => setTitle(e.target.value)}
				onBlur={save}
				onKeyDown={(e) => {
					if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
					e.preventDefault();
					save();
					onDone();
				}}
			/>
			<Button
				onClick={() => {
					save();
					onDone();
				}}
			>
				Done
			</Button>
			<IconButton
				label={`Remove ${item.title}`}
				icon="×"
				// The press would leave the box first, and save words on their way out.
				onPointerDown={() => (removed.current = true)}
				onPointerCancel={() => (removed.current = false)}
				onPointerLeave={() => (removed.current = false)}
				onClick={() => {
					removed.current = true;
					feel('warn');
					list.remove(item.id);
					onDone();
				}}
			/>
			{picking && (
				<div className={s.picker}>
					<IconPicker
						value={item.picture}
						featured={[...new Set([guess, ...BRING_ICONS].filter((p): p is string => !!p))]}
						onChange={(picture) => {
							list.change(item.id, { picture });
							setPicking(false);
						}}
					/>
				</div>
			)}
		</li>
	);
}
