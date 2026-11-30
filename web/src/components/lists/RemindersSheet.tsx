import { useEffect, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../lib/api';
import {
	askReminders,
	isApp,
	linkReminders,
	makeRemindersList,
	remindersHere,
	remindersLists,
	syncPhoneReminders,
	unlinkReminders,
	type RemindersChoice,
} from '../../lib/native';
import { LISTS, REMINDER_LINKS, useAuthStatus, useReminderLinks } from '../../lib/queries';
import { ago } from '../../lib/dates';
import { failed, syncing, useSyncStatus } from '../../lib/remindersStatus';
import { firstName } from '../../lib/people';
import type { ReminderLink } from '../../lib/types';
import Sheet from '../ui/Sheet';
import { Button, IconButton } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { Fieldset } from '../ui/Field';
import { ListRow } from '../ui/ListRow';
import sheet from '../ui/styles/Sheet.module.css';
import s from './ListView.module.css';

const device = () => (/iPad/.test(navigator.userAgent) ? 'iPad' : 'iPhone');

/** A linked list that hasn't heard from its phone this long says so. */
const QUIET_MS = 3 * 86_400_000;

/** What's wrong with a link and what to do, or null. */
export function linkProblem(l: ReminderLink, now = Date.now()) {
	if (l.lost === 'access')
		return `Reminders is off for Sprig on ${l.phoneName}. Turn it on in its Settings → Apps → Sprig → Reminders, then open Sprig there.`;
	if (l.lost === 'list')
		return `“${l.calendarName}” isn't in Reminders on ${l.phoneName} any more. Stop syncing, then pick another list.`;
	if (l.lastSync && now - Date.parse(l.lastSync) > QUIET_MS)
		return `${l.phoneName} hasn't synced since ${ago(l.lastSync)}. Open Sprig on it. If it isn't used any more, stop syncing and set it up again.`;
	return null;
}

/** The list's line in its ⋯ sheet: where it stands with Reminders. None where it isn't linked and can't be. */
export function RemindersRow({ listId, onOpen }: { listId: string; onOpen: () => void }) {
	const link = useReminderLinks().data?.find((l) => l.listId === listId);
	const me = useAuthStatus().data;
	if (!link && !(isApp && me?.signedIn && me.memberId)) return null;
	return (
		<ListRow
			title={link ? 'Syncs with Reminders' : 'Sync with Reminders'}
			detail={
				!link
					? `Keep it the same as a list in Reminders on this ${device()}.`
					: linkProblem(link)
						? '⚠️ Needs a look'
						: `${link.calendarName} on ${link.phoneName}`
			}
			trailing={
				<Button size="sm" onClick={onOpen}>
					{link ? 'Manage' : 'Set up'}
				</Button>
			}
		/>
	);
}

/** Linking a list to one in this phone's Reminders, or seeing how its link is and ending it. */
export default function RemindersSheet({
	list,
	onClose,
}: {
	list: { id: string; title: string; open: number };
	onClose: () => void;
}) {
	const link = useReminderLinks().data?.find((l) => l.listId === list.id);
	return (
		<Sheet label="Sync with Reminders" onClose={onClose} className={sheet.confirm}>
			<header className={sheet.head}>
				<h2 className={sheet.heading}>{list.title} and Reminders</h2>
				<IconButton label="Close" icon="×" className={sheet.close} onClick={onClose} />
			</header>
			{link ? <Linked link={link} open={list.open} onClose={onClose} /> : <NotLinked list={list} />}
		</Sheet>
	);
}

/** Runs one thing at a time, with what went wrong. */
function useRun() {
	const qc = useQueryClient();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const run = async (work: () => Promise<void>) => {
		setBusy(true);
		setError(null);
		try {
			await work();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy(false);
			void qc.invalidateQueries({ queryKey: REMINDER_LINKS });
			void qc.invalidateQueries({ queryKey: LISTS });
		}
	};
	return { busy, error, run };
}

/** The choice of a new Reminders list. */
const NEW = '';

function NotLinked({ list }: { list: { id: string; title: string } }) {
	const me = useAuthStatus().data;
	const taken = new Set((useReminderLinks().data ?? []).map((l) => l.calendarId));
	const qc = useQueryClient();
	const { busy, error, run } = useRun();
	const [denied, setDenied] = useState(false);
	const [choices, setChoices] = useState<RemindersChoice[] | null>(null);
	const [picked, setPicked] = useState(NEW);
	// Made already, if linking it then failed: not made again.
	const [made, setMade] = useState<RemindersChoice | null>(null);
	const phone = device();

	const ask = () =>
		run(async () => {
			if (!(await askReminders())) return setDenied(true);
			setDenied(false);
			const found = await remindersLists();
			setChoices(found);
			setPicked(found.find((c) => c.name.toLowerCase() === list.title.toLowerCase() && !taken.has(c.id))?.id ?? NEW);
		});
	const link = () =>
		run(async () => {
			let to = choices?.find((c) => c.id === picked) ?? made;
			if (!to) {
				to = await makeRemindersList(list.title);
				setMade(to);
			}
			const who = me?.signedIn && me.me ? `${firstName(me.me.name)}'s ` : '';
			const here = await remindersHere();
			const linked = await api.linkReminders(list.id, {
				phone: here,
				phoneName: `${who}${phone}`,
				calendarId: to.id,
				calendarName: to.name,
			});
			// The sheet turns to the link, which says how its first sync goes.
			syncing([list.id], true);
			qc.setQueryData<ReminderLink[]>(REMINDER_LINKS, (all = []) => [
				...all.filter((l) => l.listId !== list.id),
				linked,
			]);
			await linkReminders(here, list.id, to.id).catch((e: Error) => failed([list.id], e.message));
		});

	if (denied)
		return (
			<>
				<p className={sheet.body}>
					Sprig isn't allowed to see Reminders on this {phone}. Open Settings → Apps → Sprig → Reminders, turn it on,
					then come back here.
				</p>
				<Actions error={error}>
					<Button variant="primary" disabled={busy} onClick={() => void ask()}>
						Try again
					</Button>
				</Actions>
			</>
		);
	if (!choices)
		return (
			<>
				<p className={sheet.body}>
					The two lists stay the same: what's added, ticked, renamed, dated or deleted on one changes on the other.
					Sprig reads only the list you pick. Your {phone} asks first.
				</p>
				<Actions error={error}>
					<Button variant="primary" disabled={busy} onClick={() => void ask()}>
						Continue
					</Button>
				</Actions>
			</>
		);
	const account = (c: RemindersChoice) => (c.account ? ` · ${c.account}` : '');
	const into = choices.find((c) => c.id === picked);
	return (
		<>
			<Fieldset label="Which Reminders list">
				<Chip icon="+" pressed={!into} onClick={() => setPicked(NEW)}>
					New list
				</Chip>
				{choices
					.filter((c) => !taken.has(c.id) && c.id !== made?.id)
					.map((c) => (
						<Chip key={c.id} pressed={c.id === into?.id} onClick={() => setPicked(c.id)}>
							{c.name}
							{account(c)}
						</Chip>
					))}
			</Fieldset>
			<p className={s.pickNote}>
				{into
					? `Everyone in the family will see what's open on “${into.name}”. Open items on both lists are combined.`
					: `Makes “${list.title}” in Reminders, with what's open on this list.`}{' '}
				Sharing it in Reminders brings it to others' phones too, so only one phone needs to set this up.
			</p>
			<Actions error={error}>
				<Button variant="primary" disabled={busy} onClick={() => void link()}>
					{busy ? 'Starting…' : 'Start syncing'}
				</Button>
			</Actions>
		</>
	);
}

/** What a sync is doing: a turning ring while it goes, then ✓. */
export function SyncLine({ status, done = 'Synced' }: { status: 'syncing' | 'done'; done?: string }) {
	return (
		<span className={s.syncLine} role="status">
			<span className={status === 'syncing' ? s.syncRing : s.syncTick} aria-hidden="true">
				{status === 'done' && '✓'}
			</span>
			{status === 'syncing' ? 'Syncing…' : done}
		</span>
	);
}

function Linked({ link, open, onClose }: { link: ReminderLink; open: number; onClose: () => void }) {
	const { busy, error, run } = useRun();
	const me = useAuthStatus().data;
	const [stopping, setStopping] = useState(false);
	const status = useSyncStatus(link.listId);
	const going = status?.at === 'syncing';
	// A sync finished while this is open: said until it's closed, or the next one.
	const [finished, setFinished] = useState(false);
	const at = status?.at;
	useEffect(() => {
		if (at) setFinished(at === 'done');
	}, [at]);
	const problem = linkProblem(link);
	const mine = isApp && me?.signedIn && me.memberId === link.memberId;
	return (
		<>
			<p className={sheet.body}>
				{problem ? 'Linked to' : 'Syncs automatically with'} “{link.calendarName}” in Reminders on {link.phoneName}.{' '}
				{!going && !finished && (link.lastSync ? `Last synced ${ago(link.lastSync)}.` : 'Not synced yet.')}
			</p>
			{(going || finished) && (
				<p className={sheet.body}>
					<SyncLine
						status={going ? 'syncing' : 'done'}
						done={`All synced: ${open} open ${open === 1 ? 'item' : 'items'} on both lists.`}
					/>
				</p>
			)}
			{status?.at === 'failed' && !problem && <p className={s.error}>Couldn't sync. {status.why}</p>}
			{problem && <p className={s.error}>{problem}</p>}
			<p className={s.pickNote}>
				Changes here reach Reminders usually within a minute, when iOS allows. Changes in Reminders come when Sprig is
				opened there, or now and then in the background. Who it's for and recipe headings stay in Sprig.
			</p>
			{stopping && <p className={s.pickNote}>Both lists keep everything on them; they just stop changing together.</p>}
			{error && <p className={s.error}>{error}</p>}
			<div className={`${sheet.actions} ${s.syncActions}`}>
				<Button
					variant={stopping ? 'destructive' : 'danger'}
					disabled={busy}
					onClick={() =>
						stopping
							? void run(async () => {
									await api.unlinkReminders(link.listId);
									await unlinkReminders(link.listId);
									onClose();
								})
							: setStopping(true)
					}
				>
					{stopping ? 'Tap again to stop' : 'Stop syncing'}
				</Button>
				{mine && !stopping && (
					<Button
						disabled={busy || going}
						onClick={() =>
							void run(async () => {
								syncing([link.listId], true);
								// What went wrong is said by the status.
								await syncPhoneReminders().catch((e: Error) => failed([link.listId], e.message));
							})
						}
					>
						{going ? 'Syncing…' : 'Check for changes'}
					</Button>
				)}
			</div>
		</>
	);
}

function Actions({ error, children }: { error: string | null; children: ReactNode }) {
	return (
		<>
			{error && <p className={s.error}>{error}</p>}
			<div className={sheet.actions}>
				<span className={sheet.spacer} />
				{children}
			</div>
		</>
	);
}
