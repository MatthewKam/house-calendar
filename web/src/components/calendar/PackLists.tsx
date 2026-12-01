import { useState, type KeyboardEvent } from 'react';
import { LIST_FULL, MOST_ITEMS } from '../../../../shared/events.ts';
import { toWords, type PackList } from '../../../../shared/packLists.ts';
import { useChangePackLists, usePackLists } from '../../lib/queries';
import type { ChecklistItem } from '../../lib/types';
import { Button } from '../ui/Button';
import { Field, Input } from '../ui/Field';
import { List, ListRow } from '../ui/ListRow';
import s from './styles/PackLists.module.css';

/** What of a saved list isn't on this one already. */
function missing(items: ChecklistItem[], list: PackList) {
	const has = new Set(items.map((x) => x.title.trim().toLowerCase()));
	return list.items.filter((x) => !has.has(x.title.toLowerCase()));
}

/**
 * Saved pack lists under an event's own: use one (what's missing is added), keep this one to use again,
 * or change a saved one's name and words. Opened in place: it can sit in the event's form.
 */
export default function PackLists({
	items,
	busy,
	onUse,
}: {
	items: ChecklistItem[];
	busy: boolean;
	/** The ones to add. */
	onUse: (items: PackList['items']) => void;
}) {
	const saved = usePackLists().data ?? [];
	const { save, change, remove } = useChangePackLists();
	// What's open: the saved ones, this one being kept, or a saved one being changed.
	const [full, setFull] = useState<string | null>(null);
	const [open, setOpen] = useState<'use' | 'keep' | PackList | null>(null);

	if (open === 'use')
		return (
			<div className={s.panel}>
				<List label="Saved lists">
					{saved.map((l) => (
						<ListRow
							key={l.id}
							title={l.name}
							detail={l.items.map((x) => x.title).join(', ')}
							trailing={
								<>
									<Button size="sm" variant="quiet" aria-label={`Edit ${l.name}`} onClick={() => setOpen(l)}>
										Edit
									</Button>
									<Button
										size="sm"
										aria-label={`Use ${l.name}`}
										disabled={busy}
										onClick={() => {
											const more = missing(items, l);
											// All of it or nothing: never part of it, without saying so.
											if (items.length + more.length > MOST_ITEMS) return setFull(l.name);
											if (more.length) onUse(more);
											setOpen(null);
										}}
									>
										Use
									</Button>
								</>
							}
						/>
					))}
				</List>
				{full && (
					<p className={s.problem} role="alert">
						{full} doesn't fit. {LIST_FULL}
					</p>
				)}
				{!saved.length && <p className={s.none}>No saved lists.</p>}
				<div className={s.row}>
					<Button variant="quiet" onClick={() => setOpen(null)}>
						Close
					</Button>
				</div>
			</div>
		);

	if (open === 'keep')
		return (
			<ListForm
				saved={saved}
				busy={save.isPending}
				error={save.error?.message}
				onCancel={() => setOpen(null)}
				onSave={(name, words) =>
					save.mutate(
						{ name, words, items: items.map(({ title, picture }) => ({ title, picture })) },
						{ onSuccess: () => setOpen(null) },
					)
				}
			/>
		);

	if (open)
		return (
			<ListForm
				key={open.id}
				list={open}
				saved={saved}
				busy={change.isPending || remove.isPending}
				error={(change.error ?? remove.error)?.message}
				onCancel={() => setOpen('use')}
				onSave={(name, words) => change.mutate({ id: open.id, name, words }, { onSuccess: () => setOpen('use') })}
				onDelete={() => remove.mutate(open.id, { onSuccess: () => setOpen('use') })}
			/>
		);

	if (!saved.length && !items.length) return null;
	return (
		<div className={s.row}>
			{saved.length > 0 && (
				<Button size="sm" onClick={() => setOpen('use')}>
					Use a saved list
				</Button>
			)}
			{items.length > 0 && (
				<Button
					size="sm"
					disabled={busy}
					onClick={() => {
						save.reset();
						setOpen('keep');
					}}
				>
					Save this list
				</Button>
			)}
		</div>
	);
}

/** A saved list's name, and the words that add it to events. */
function ListForm({
	list,
	saved,
	busy,
	error,
	onSave,
	onCancel,
	onDelete,
}: {
	/** One being changed; a new one without. */
	list?: PackList;
	saved: PackList[];
	busy: boolean;
	error?: string;
	onSave: (name: string, words: string[]) => void;
	onCancel: () => void;
	onDelete?: () => void;
}) {
	const [name, setName] = useState(list?.name ?? '');
	const [typed, setTyped] = useState<string | null>(null);
	const [deleting, setDeleting] = useState(false);
	const same = list
		? undefined
		: saved.find((l) => l.name.toLowerCase() === name.trim().replace(/\s+/g, ' ').toLowerCase());
	// Saving over one keeps its words, until they're changed here.
	const text = typed ?? (list ?? same)?.words.join(', ') ?? '';
	const submit = () => name.trim() && !busy && onSave(name, toWords(text));
	// Enter saves this, not the event's form it may sit in.
	const onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Enter') return;
		e.preventDefault();
		submit();
	};
	return (
		<div className={s.panel}>
			<Field label="Name" hint={same && `Replaces what's on ${same.name}. Events that have it keep theirs.`}>
				<Input
					value={name}
					maxLength={60}
					placeholder="Soccer"
					autoFocus
					onChange={(e) => setName(e.target.value)}
					onKeyDown={onKey}
				/>
			</Field>
			<Field
				label="Add it by itself to events called"
				hint="Words in the title, with commas between. Leave it empty to add it yourself. Lists you've made or taken off stay as they are."
			>
				<Input
					value={text}
					placeholder="soccer, football practice"
					onChange={(e) => setTyped(e.target.value)}
					onKeyDown={onKey}
				/>
			</Field>
			{error && (
				<p className={s.problem} role="alert">
					{error}
				</p>
			)}
			<div className={s.row}>
				{onDelete && (
					<Button
						variant={deleting ? 'destructive' : 'danger'}
						disabled={busy}
						onClick={() => (deleting ? onDelete() : setDeleting(true))}
					>
						{deleting ? 'Delete for good' : 'Delete'}
					</Button>
				)}
				<Button variant="quiet" onClick={onCancel}>
					Cancel
				</Button>
				<Button variant="primary" disabled={!name.trim() || busy} onClick={submit}>
					Save
				</Button>
			</div>
		</div>
	);
}
