import { Fragment, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AdminUser, HouseholdTag } from '../../../../shared/admin.ts';
import { SERVER, authHeaders } from '../../lib/native';
import { Card } from '../ui/Card';
import { Field, Input } from '../ui/Field';
import { List, ListRow } from '../ui/ListRow';
import { Tag } from '../ui/Chip';
import { shortDay } from './DayChart';
import { ago, plural } from './words';
import s from './Admin.module.css';

// Every account: its name and emails, newest first, tagged like the households. Kids are counted, never named.

export const TAGS: Record<Exclude<HouseholdTag, null>, string> = {
	you: 'Yours',
	test: 'Your test',
	review: 'App Review',
	demo: 'Demo',
};

async function load(): Promise<AdminUser[]> {
	const res = await fetch(`${SERVER}/api/admin/users`, { headers: authHeaders() });
	if (!res.ok) throw new Error(`The user list couldn't load (${res.status}).`);
	return ((await res.json()) as { users: AdminUser[] }).users;
}

/** Its households, "#3 (2 kids)", each number a button to that household's row; or "No household yet". */
function HouseholdsOf({ user, onJump }: { user: AdminUser; onJump: (number: number) => void }) {
	if (!user.households.length) return <>No household yet</>;
	return (
		<>
			{user.households.map((h, i) => (
				<Fragment key={h.number}>
					{i > 0 && ', '}
					<button
						type="button"
						className={s.jump}
						aria-label={`Go to household ${h.number}`}
						onClick={() => onJump(h.number)}
					>
						#{h.number}
					</button>
					{h.role === 'kid' ? ' as a kid' : ''} ({plural(h.kids, 'kid')})
				</Fragment>
			))}
		</>
	);
}

export default function Users({ today, onJump }: { today: string; onJump: (number: number) => void }) {
	const q = useQuery({ queryKey: ['admin', 'users'], queryFn: load, refetchInterval: 60_000 });
	const [search, setSearch] = useState('');
	const users = q.data ?? [];
	const words = search.trim().toLowerCase();
	const shown = words
		? users.filter((u) => u.name.toLowerCase().includes(words) || u.emails.some((e) => e.includes(words)))
		: users;
	const day = (iso: string) => (iso.slice(0, 10) === today ? 'today' : shortDay(iso.slice(0, 10)));
	return (
		<Card title={`Users (${words ? `${shown.length} of ${users.length}` : users.length}, newest first)`}>
			<div className={s.find}>
				<Field label="Search by name or email">
					<Input type="search" autoComplete="off" value={search} onChange={(e) => setSearch(e.target.value)} />
				</Field>
			</div>
			{q.isError && (
				<p className={s.muted} role="alert">
					{q.error.message}
				</p>
			)}
			{q.isSuccess && !shown.length && <p className={s.muted}>{words ? 'No one matches.' : 'No one yet.'}</p>}
			<List divided>
				{shown.map((u) => (
					<ListRow
						key={`${u.createdAt}${u.emails[0] ?? u.name}`}
						title={
							<>
								{u.name} {u.tag && <Tag>{TAGS[u.tag]}</Tag>}
							</>
						}
						detail={
							<>
								{u.emails.join(', ') || 'No email'} · <HouseholdsOf user={u} onJump={onJump} /> · joined{' '}
								{day(u.createdAt)} · active {ago(u.lastActive)}
							</>
						}
					/>
				))}
			</List>
		</Card>
	);
}
