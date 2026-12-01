import { useRef, useState } from 'react';
import { addDays, dayKey, fromDayKey, longDate, timeLabel } from '../../lib/dates';
import {
	useMembers,
	usePlansAccess,
	useSpecialReminders,
	usePackLater,
	useTickChecklist,
	useToPack,
} from '../../lib/queries';
import { firstName } from '../../lib/people';
import type { ToPackEvent } from '../../../../shared/events.ts';
import type { CalEvent } from '../../lib/types';
import { listDone } from '../calendar/EventChecklist';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import Checklist from '../ui/Checklist';
import s from './Today.module.css';

/** An event's day and time, from today: "today, 5:30 PM", "tomorrow", "Friday, 9:00 AM" (this week), "Friday, December 18". */
function whenFrom(event: Pick<CalEvent, 'allDay' | 'start'>, today: string) {
	const day = event.allDay ? event.start : dayKey(new Date(event.start));
	const named =
		day === today
			? 'today'
			: day === dayKey(addDays(fromDayKey(today), 1))
				? 'tomorrow'
				: day > today && day < dayKey(addDays(fromDayKey(today), 7))
					? fromDayKey(day).toLocaleDateString([], { weekday: 'long' })
					: longDate(fromDayKey(day));
	return event.allDay ? named : `${named}, ${timeLabel(event.start)}`;
}

/** The things on it whose time has come. */
const dueOf = (e: ToPackEvent) => (e.checklist ?? []).filter((x) => e.due?.includes(x.id));

/**
 * What you're to pack: a card for each event with things whose time has come (their own clocks), to tick off
 * here. What's left carries over until the event starts. One packed while Today's open stays until
 * it's left, so a wrong tick can be taken back.
 */
export default function ToPack({
	today,
	now,
	onOpenEvent,
}: {
	today: string;
	now: Date;
	onOpenEvent: (event: CalEvent) => void;
}) {
	const access = usePlansAccess();
	const events = useToPack(access.reminders).data ?? [];
	const reminders = useSpecialReminders(access.reminders).data ?? [];
	const members = useMembers().data ?? [];
	const tick = useTickChecklist();
	const put = usePackLater();
	/** The ones put away just now, with their event and when they're back, so it can be undone. */
	const [away, setAway] = useState<Record<string, { event: ToPackEvent; until: string }>>({});
	/** The ones with something left when they were seen here. */
	const seen = useRef(new Set<string>());
	if (!access.reminders) return null;
	const shown = events.filter((e) => {
		// (A new event shows in every list of them for a moment, before it's saved: it has no list yet.)
		const due = dueOf(e);
		if (!due.length) return false;
		if (e.allDay ? e.start < today : Date.parse(e.start) <= now.getTime()) return false;
		const key = `${e.id} ${e.start}`;
		if (due.some((x) => !x.done)) seen.current.add(key);
		return seen.current.has(key);
	});
	/** "today, 7:00 PM", "Thursday, December 3, 7:00 PM". */
	const backAt = (until: string) => whenFrom({ allDay: false, start: until }, today);
	const gone = Object.values(away).filter((a) => a.until > now.toISOString());
	return (
		<>
			{gone.map(({ event, until }) => (
				<Card key={`away ${event.id}`} aria-label={`${event.title}, saved for later`}>
					<div className={s.packAway}>
						<span>
							{event.title}: back {backAt(until)}
						</span>
						<Button
							variant="link"
							aria-label={`Undo: ${event.title} back on Today`}
							onClick={() =>
								put.now.mutate(event.id, {
									onSuccess: () =>
										setAway((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== event.id))),
								})
							}
						>
							Undo
						</Button>
					</div>
				</Card>
			))}
			{shown
				.filter((e) => !gone.some((a) => a.event.id === e.id))
				.map((e) => {
					const due = dueOf(e);
					const mine = reminders.filter(
						(r) => r.mine && r.pack && r.key === e.planKey && (!r.itemId || e.due.includes(r.itemId)),
					);
					const by = members.find((m) => mine.some((r) => r.setBy === m.id));
					const notes = [...mine.map((r) => r.note), by && `From ${firstName(by.name)}`].filter(Boolean);
					return (
						<Card
							key={e.id}
							title={`For ${whenFrom(e, today)}`}
							action={
								<Button size="sm" aria-label={`Open ${e.title}`} onClick={() => onOpenEvent(e)}>
									Open
								</Button>
							}
						>
							<Checklist
								label={e.title}
								name={`List for ${e.title}`}
								plain
								items={due}
								count={listDone}
								editHint=""
								footnote={[...new Set(notes)].join(' · ') || undefined}
								locked
								placeholder=""
								itemLabel=""
								icons={[]}
								onTick={(x, done) => tick.mutate({ id: e.id, itemId: x.id, done })}
								onSave={() => {}}
								extra={
									e.later &&
									due.some((x) => !x.done) && (
										<Button
											variant="link"
											className={s.packLater}
											disabled={put.later.isPending}
											onClick={() =>
												put.later.mutate(e.id, {
													onSuccess: ({ until }) => setAway((all) => ({ ...all, [e.id]: { event: e, until } })),
												})
											}
										>
											Save for later
										</Button>
									)
								}
							/>
							{put.later.isError && put.later.variables === e.id && (
								<p className={s.none} role="alert">
									{put.later.error.message}
								</p>
							)}
						</Card>
					);
				})}
		</>
	);
}
