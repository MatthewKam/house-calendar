import { useRef } from 'react';
import { addDays, dayKey, fromDayKey, longDate, timeLabel } from '../../lib/dates';
import { useMembers, usePlansAccess, useSpecialReminders, useTickChecklist, useToPack } from '../../lib/queries';
import { firstName } from '../../lib/people';
import type { CalEvent } from '../../lib/types';
import { packed } from '../calendar/EventChecklist';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import Checklist from '../ui/Checklist';

/** An event's day and time, from today: "today, 5:30 PM", "tomorrow", "Friday, December 4, 9:00 AM". */
function whenFrom(event: CalEvent, today: string) {
	const day = event.allDay ? event.start : dayKey(new Date(event.start));
	const named =
		day === today ? 'today' : day === dayKey(addDays(fromDayKey(today), 1)) ? 'tomorrow' : longDate(fromDayKey(day));
	return event.allDay ? named : `${named}, ${timeLabel(event.start)}`;
}

/**
 * What you're to pack: a card for each event whose reminder with the pack list has come, to tick off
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
	/** The ones with something left when they were seen here. */
	const seen = useRef(new Set<string>());
	if (!access.reminders) return null;
	const shown = events.filter((e) => {
		// (A new event shows in every list of them for a moment, before it's saved: it has no list yet.)
		if (!e.checklist?.length) return false;
		if (e.allDay ? e.start < today : Date.parse(e.start) <= now.getTime()) return false;
		const key = `${e.id} ${e.start}`;
		if (e.checklist.some((x) => !x.done)) seen.current.add(key);
		return seen.current.has(key);
	});
	return (
		<>
			{shown.map((e) => {
				const mine = reminders.filter((r) => r.mine && r.pack && r.key === e.planKey);
				const by = members.find((m) => mine.some((r) => r.setBy === m.id));
				const notes = [...mine.map((r) => r.note), by && `From ${firstName(by.name)}`].filter(Boolean);
				return (
					<Card
						key={e.id}
						title={`Pack for ${whenFrom(e, today)}`}
						action={
							<Button size="sm" aria-label={`Open ${e.title}`} onClick={() => onOpenEvent(e)}>
								Open
							</Button>
						}
					>
						<Checklist
							label={`🎒 ${e.title}`}
							name={`Pack list for ${e.title}`}
							items={e.checklist}
							count={packed}
							editHint=""
							footnote={[...new Set(notes)].join(' · ') || undefined}
							locked
							placeholder=""
							itemLabel=""
							icons={[]}
							onTick={(x, done) => tick.mutate({ id: e.id, itemId: x.id, done })}
							onSave={() => {}}
						/>
					</Card>
				);
			})}
		</>
	);
}
