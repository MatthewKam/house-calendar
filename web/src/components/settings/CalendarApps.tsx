import { useState, type FormEvent } from 'react';
import { useAddApp, useAuthStatus, useCalendarApps, useChangeApp, useCheckApp, useRemoveApp } from '../../lib/queries';
import { ago } from '../../lib/dates';
import { APPS, appInfo, comingText, type AppInfo } from '../../lib/calendarApps';
import type { Member } from '../../lib/types';
import type { CalendarApp } from '../../../../shared/calendarApps.ts';
import { Button, IconButton } from '../ui/Button';
import { Field, Input, Select } from '../ui/Field';
import { List, ListRow } from '../ui/ListRow';
import ConfirmDialog from '../ui/ConfirmDialog';
import Sheet from '../ui/Sheet';
import SeePlans from './SeePlans';
import sheet from '../ui/styles/Sheet.module.css';
import s from '../account/styles/Account.module.css';
import panel from './styles/Settings.module.css';

const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Settings → Calendars → Apps: other apps synced into the calendar (GameChanger, a school's), each by the
 * calendar link it gives. One way: changes are made in the app.
 */
export default function CalendarApps({ members }: { members: Member[] }) {
	const status = useAuthStatus().data;
	const list = useCalendarApps().data;
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<CalendarApp | null>(null);
	if (!list) return null;
	const canChange = status?.signedIn ? status.parent : true;
	const full = list.apps.length >= list.limit;

	return (
		<section className={panel.bare}>
			{list.apps.length > 0 && (
				<ul className={s.people}>
					{list.apps.map((a) => {
						const who = members.find((m) => m.id === a.memberId);
						const app = appInfo(a.app);
						return (
							<li key={a.id} className={s.person}>
								<span className={s.dot} style={{ background: who?.color ?? 'var(--line)' }} />
								<span className={s.who}>
									<span>{a.name}</span>
									<span className={s.how}>
										{[a.app !== 'other' && app.name, who?.name].filter(Boolean).map((x) => `${x} · `)}
										{a.lastError ? (
											<span className={s.error}>{a.lastError}</span>
										) : a.lastSuccess ? (
											`${comingText(a.upcoming)}, read ${ago(a.lastSuccess)}`
										) : (
											'Reading…'
										)}
									</span>
									{a.lastError && <span className={s.how}>Its events stay here until it works again.</span>}
								</span>
								{canChange && (
									<Button
										variant="link"
										size="sm"
										aria-label={`${a.lastError ? 'Replace the link for' : 'Edit'} ${a.name}`}
										onClick={() => setEditing(a)}
									>
										{a.lastError ? 'Replace link' : 'Edit'}
									</Button>
								)}
							</li>
						);
					})}
				</ul>
			)}
			{!canChange ? (
				<p className={s.hint}>A guardian adds apps, from their phone or after unlocking with their PIN.</p>
			) : full ? (
				<>
					<p className={s.hint}>Your family has {list.limit} apps, the most it can. Remove one to add another.</p>
					<SeePlans />
				</>
			) : (
				<Button
					variant={list.apps.length ? 'secondary' : 'primary'}
					icon="+"
					style={{ alignSelf: 'flex-start' }}
					onClick={() => setAdding(true)}
				>
					Add an app
				</Button>
			)}
			<p className={s.hint}>
				Events from a team, school or club app show here and stay up to date. Changes are made in that app.
			</p>
			{adding && <AddApp members={members} onClose={() => setAdding(false)} />}
			{editing && <EditApp app={editing} onClose={() => setEditing(null)} />}
		</section>
	);
}

function Steps({ app }: { app: AppInfo }) {
	return (
		<>
			<ol className={`${s.hint} ${panel.steps}`}>
				{app.steps.map((step) => (
					<li key={step}>{step}</li>
				))}
			</ol>
			<p className={s.hint}>{app.help}</p>
		</>
	);
}

/** Where a calendar link is pasted. */
function LinkField({
	label,
	value,
	onChange,
	error,
	autoFocus,
	disabled,
}: {
	label: string;
	value: string;
	onChange: (link: string) => void;
	error?: string;
	autoFocus?: boolean;
	disabled?: boolean;
}) {
	return (
		<Field label={label} error={error}>
			<Input
				inputMode="url"
				autoCapitalize="none"
				autoComplete="off"
				autoCorrect="off"
				spellCheck={false}
				placeholder="webcal:// or https://"
				value={value}
				maxLength={2000}
				autoFocus={autoFocus}
				disabled={disabled}
				onChange={(e) => onChange(e.target.value)}
			/>
		</Field>
	);
}

/** Pick the app, paste its link, then (once Sprig has read it) what to call it and whose it is. */
function AddApp({ members, onClose }: { members: Member[]; onClose: () => void }) {
	const [app, setApp] = useState<AppInfo | null>(null);
	const [link, setLink] = useState('');
	const [name, setName] = useState('');
	const [memberId, setMemberId] = useState('');
	const check = useCheckApp();
	const add = useAddApp();
	const found = check.data;
	const busy = check.isPending || add.isPending;

	function submit(e: FormEvent) {
		e.preventDefault();
		if (!app || busy) return;
		if (!found) {
			if (link.trim().length >= 8)
				check.mutate({ link: link.trim(), timeZone: ZONE }, { onSuccess: (f) => setName(f.name ?? '') });
		} else if (name.trim())
			add.mutate(
				{ app: app.id, link: link.trim(), name: name.trim(), timeZone: ZONE, memberId: memberId || null },
				{ onSuccess: onClose },
			);
	}
	function back() {
		add.reset();
		if (found) check.reset();
		else {
			check.reset();
			setApp(null);
			setLink('');
		}
	}

	const title = app ? (app.id === 'other' ? 'Add another app' : `Add ${app.name}`) : 'Add an app';
	return (
		<Sheet label={title} onClose={onClose} onSubmit={submit} keepOpen={busy}>
			<header className={sheet.head}>
				<h2 className={sheet.heading}>{title}</h2>
				<IconButton label="Close" icon="×" className={sheet.close} onClick={onClose} />
			</header>
			{!app ? (
				<List divided>
					{APPS.map((a) => (
						<ListRow
							key={a.id}
							leading={<span aria-hidden="true">{a.icon}</span>}
							title={a.name}
							detail={a.detail}
							onClick={() => setApp(a)}
						/>
					))}
				</List>
			) : !found ? (
				<>
					<Steps app={app} />
					<LinkField
						label="Calendar link"
						value={link}
						disabled={busy}
						error={check.error?.message}
						onChange={(v) => {
							setLink(v);
							if (check.isError) check.reset();
						}}
					/>
				</>
			) : (
				<>
					<p role="status" className={panel.found}>
						{found.upcoming
							? `Found ${comingText(found.upcoming)}.`
							: 'The link works. There’s nothing coming up on it yet; events show here when they’re added.'}
					</p>
					<Field label="Name">
						<Input
							value={name}
							maxLength={100}
							autoFocus
							placeholder={app.example}
							onChange={(e) => setName(e.target.value)}
						/>
					</Field>
					<Field label="Whose is it?" hint="By event: a name in an event’s title says who it’s for.">
						<Select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
							<option value="">By event</option>
							{members.map((m) => (
								<option key={m.id} value={m.id}>
									{m.name}
								</option>
							))}
						</Select>
					</Field>
					{add.isError && (
						<p className={s.error} role="alert">
							{add.error.message}
						</p>
					)}
				</>
			)}
			<div className={sheet.actions}>
				{app && (
					<Button onClick={back} disabled={busy}>
						Back
					</Button>
				)}
				<span className={sheet.spacer} />
				{!app ? (
					<Button onClick={onClose}>Cancel</Button>
				) : !found ? (
					<Button variant="primary" type="submit" disabled={busy || link.trim().length < 8}>
						{busy ? 'Checking…' : 'Check link'}
					</Button>
				) : (
					<Button variant="primary" type="submit" disabled={busy || !name.trim()}>
						{busy ? 'Adding…' : 'Add'}
					</Button>
				)}
			</div>
		</Sheet>
	);
}

/** Its name, a new link (a new season's, or when the old one stopped working), and removing it. */
function EditApp({ app, onClose }: { app: CalendarApp; onClose: () => void }) {
	const info = appInfo(app.app);
	const [name, setName] = useState(app.name);
	const [link, setLink] = useState('');
	const [removing, setRemoving] = useState(false);
	const change = useChangeApp();
	const remove = useRemoveApp();
	const busy = change.isPending || remove.isPending;
	const newName = name.trim() !== app.name ? name.trim() : undefined;
	const newLink = link.trim() || undefined;
	const ready = !!name.trim() && (!newLink || newLink.length >= 8) && (!!newName || !!newLink);

	function submit(e: FormEvent) {
		e.preventDefault();
		if (!ready || busy) return;
		change.mutate(
			{ id: app.id, patch: { ...(newName ? { name: newName } : {}), ...(newLink ? { link: newLink } : {}) } },
			{ onSuccess: onClose },
		);
	}
	return (
		<>
			<Sheet label={`Edit ${app.name}`} onClose={onClose} onSubmit={submit} keepOpen={busy}>
				<header className={sheet.head}>
					<h2 className={sheet.heading}>{app.name}</h2>
					<IconButton label="Close" icon="×" className={sheet.close} onClick={onClose} />
				</header>
				<Field label="Name">
					<Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
				</Field>
				<Steps app={info} />
				<LinkField
					label={app.lastError ? 'New link' : 'New link (leave empty to keep the one it has)'}
					value={link}
					disabled={busy}
					autoFocus={!!app.lastError}
					error={newLink ? change.error?.message : undefined}
					onChange={(v) => {
						setLink(v);
						if (change.isError) change.reset();
					}}
				/>
				{((change.isError && !newLink) || remove.isError) && (
					<p className={s.error} role="alert">
						{(change.error ?? remove.error)?.message}
					</p>
				)}
				<div className={sheet.actions}>
					<Button variant="danger" disabled={busy} onClick={() => setRemoving(true)}>
						Remove
					</Button>
					<span className={sheet.spacer} />
					<Button onClick={onClose} disabled={busy}>
						Cancel
					</Button>
					<Button variant="primary" type="submit" disabled={busy || !ready}>
						{change.isPending ? 'Saving…' : 'Save'}
					</Button>
				</div>
			</Sheet>
			{removing && (
				<ConfirmDialog
					title={`Remove ${app.name}?`}
					confirmLabel="Remove"
					onCancel={() => setRemoving(false)}
					onConfirm={() => {
						setRemoving(false);
						remove.mutate(app.id, { onSuccess: onClose });
					}}
				>
					Its events leave Sprig, with their lists and reminders. Nothing changes in{' '}
					{app.app === 'other' ? 'the app' : info.name}.
				</ConfirmDialog>
			)}
		</>
	);
}
