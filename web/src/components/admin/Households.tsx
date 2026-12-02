import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AdminFound, AdminHousehold } from '../../../../shared/admin.ts';
import { SERVER, authHeaders } from '../../lib/native';
import { Card } from '../ui/Card';
import { Field, Input } from '../ui/Field';
import { List, ListRow } from '../ui/ListRow';
import { Tag } from '../ui/Chip';
import { Button } from '../ui/Button';
import { shortDay } from './DayChart';
import { ago, plural } from './words';
import { TAGS } from './Users';
import s from './Admin.module.css';

async function post<T>(what: string, body: object): Promise<T> {
	const res = await fetch(`${SERVER}/api/admin/${what}`, {
		method: 'POST',
		headers: { ...authHeaders(), 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	const got = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
	if (!res.ok || !got) throw new Error(got?.error ?? `That didn't work (${res.status}).`);
	return got;
}

/** The households, latest active first, with Premium to give or take back; and finding one by an email. */
export default function Households({
	households,
	all,
	plansOn,
	today,
	jump,
}: {
	households: AdminHousehold[];
	/** Every one, for finding: not only those shown. */
	all: AdminHousehold[];
	plansOn: boolean;
	today: string;
	/** The household the user list jumped to: shown (out of a search), scrolled to and flashed. */
	jump: { number: number; at: number } | null;
}) {
	const client = useQueryClient();
	const [email, setEmail] = useState('');
	const find = useMutation({ mutationFn: (email: string) => post<AdminFound>('find', { email }) });
	const give = useMutation({
		mutationFn: ({ number, createdAt, premium }: { number: number; createdAt: string; premium: boolean }) =>
			post('premium', { number, createdAt, premium }),
		onSettled: () => client.invalidateQueries({ queryKey: ['admin'] }),
	});
	const found = find.data?.numbers;
	useEffect(() => {
		if (!jump) return;
		if (found && !found.includes(jump.number)) {
			setEmail('');
			find.reset();
			return; // shown next time round, then scrolled to
		}
		const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
		document
			.getElementById(`household-${jump.number}`)
			?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'center' });
		// eslint-disable-next-line react-hooks/exhaustive-deps -- `find` is a new object each render
	}, [jump, found]);
	const shown = found ? all.filter((h) => found.includes(h.number)) : households;
	const sorted = [...shown].sort((a, b) => (b.lastActive ?? '').localeCompare(a.lastActive ?? ''));
	return (
		<Card
			title={found ? `Found ${plural(shown.length, 'household')}` : `Households (${shown.length}, latest active first)`}
		>
			<form
				className={s.find}
				onSubmit={(e) => {
					e.preventDefault();
					if (email.trim()) find.mutate(email.trim());
				}}
			>
				<Field label="Find by a guardian's email" error={find.error?.message}>
					<Input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
				</Field>
				<Button type="submit" disabled={find.isPending || !email.trim()}>
					Find
				</Button>
				{found && (
					<Button
						variant="quiet"
						onClick={() => {
							setEmail('');
							find.reset();
						}}
					>
						Show all
					</Button>
				)}
			</form>
			{!plansOn && (
				<p className={s.muted}>Plans are off: no one is limited yet, and Premium given now counts from then.</p>
			)}
			{give.error && (
				<p className={s.muted} role="alert">
					{give.error.message}
				</p>
			)}
			{found && !shown.length && <p className={s.muted}>No guardian has that email.</p>}
			<List divided>
				{sorted.map((h) => {
					const devices = h.devices.user + h.devices.device + h.devices.wall;
					return (
						<ListRow
							key={h.number}
							leading={
								<span
									key={jump?.number === h.number ? jump.at : 'still'}
									id={`household-${h.number}`}
									className={[s.number, jump?.number === h.number && s.jumped].filter(Boolean).join(' ')}
								>
									#{h.number}
								</span>
							}
							title={
								<>
									{plural(h.guardians, 'guardian')}, {plural(h.kids, 'kid')} {h.tag && <Tag>{TAGS[h.tag]}</Tag>}{' '}
									{h.premium && (
										<Tag>
											{h.premium === 'admin'
												? 'Premium, always'
												: h.premium === 'bought'
													? 'Premium, bought'
													: 'Premium, given'}
										</Tag>
									)}
								</>
							}
							detail={`started ${h.createdAt.slice(0, 10) === today ? 'today' : shortDay(h.createdAt.slice(0, 10))} · ${plural(devices, 'device')} (${h.devices.device} kid, ${h.devices.wall} wall) · active ${ago(h.lastActive)}`}
							trailing={
								h.premium === 'admin' || h.premium === 'bought' || h.tag === 'demo' ? undefined : (
									<Button
										size="sm"
										variant={h.premium ? 'quiet' : 'secondary'}
										disabled={give.isPending}
										aria-label={`${h.premium ? 'Take back' : 'Give'} Premium, household ${h.number}`}
										onClick={() => give.mutate({ number: h.number, createdAt: h.createdAt, premium: !h.premium })}
									>
										{h.premium ? 'Take back' : 'Give Premium'}
									</Button>
								)
							}
						/>
					);
				})}
			</List>
		</Card>
	);
}
