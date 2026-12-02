import { fromApp } from '../../lib/calendarApps';
import { useState, type FormEvent } from 'react';
import { addDays, dayKey, deviceZone, fromDayKey, timeLabel, longDate } from '../../lib/dates';
import { UNASSIGNED } from '../../lib/color';
import {
	useCalendarApps,
	useCalendars,
	useEventAlerts,
	useEventRule,
	usePlansAccess,
	useSetEventAlert,
	useSetPeople,
	useSetSpecial,
	useSetVisibility,
} from '../../lib/queries';
import type { CalEvent, EventInput, Member, Scope, Visibility } from '../../lib/types';
import { PencilIcon } from '../ui/icons';
import { Button, IconButton } from '../ui/Button';
import TravelInfo from './TravelInfo';
import type { EventList } from './EventChecklist';
import { useEventList } from './useEventList';
import { EventReminders, NewEventReminders, type NewReminder } from './Reminders';
import EventForecast from './EventForecast';
import AlertPick from './AlertPick';
import RepeatPick, { fromRepeat, sameRepeat, repeatProblem, toRepeat, type RepeatDraft } from './RepeatPick';
import { alertChanges, wholeDays } from '../../../../shared/eventAlerts.ts';
import AddressInput from './AddressInput';
import { PickChip } from '../ui/NameChip';
import { feel } from '../../lib/haptics';
import sheet from '../ui/styles/Sheet.module.css';
import { Segmented } from '../ui/Segmented';
import s from './styles/EventDialog.module.css';
import DateInput, { TimeInput } from '../ui/DateInput';
import { CalendarPick, useNewEventCalendar } from './CalendarPick';
import ZonePick from './ZonePick';
import { clockIn, instantIn } from '../../lib/timeZones';
import Sheet from '../ui/Sheet';
import ConfirmDialog from '../ui/ConfirmDialog';
import { InfoButton } from '../ui/InfoButton';
import Switch from '../ui/Switch';

import { List, ListRow } from '../ui/ListRow';

interface Props {
	day: string;
	event?: CalEvent;
	members: Member[];
	onSave: (input: EventInput) => void;
	/** scope "all": every day of a repeating iCloud event. */
	onDelete: (event: CalEvent, scope?: Scope) => void;
	onClose: () => void;
	/** iCloud events can be changed here (and are sent to iCloud). */
	canEditSynced?: boolean;
	/** The parent lock is on: the event is shown, but nothing can be changed. */
	locked?: boolean;
	/** A new special day (from Today's special days): all day, for everyone, marked special. */
	special?: boolean;
}

/**
 * Who an event is for: tap people to add or remove them (any number), or turn on Everyone.
 * Shared by the event form and the iCloud event summary.
 */
function WhoPicker({
	members,
	value,
	onChange,
}: {
	members: Member[];
	value: string[];
	onChange: (ids: string[]) => void;
}) {
	// Everyone: nobody in particular, or every person picked. Turned off, it's back to the last few picked
	// (or the first person, as a new event starts).
	const isEveryone = (ids: string[]) => ids.length === 0 || members.every((m) => ids.includes(m.id));
	const everyone = isEveryone(value);
	const [last, setLast] = useState(everyone ? members.slice(0, 1).map((m) => m.id) : value);
	const change = (ids: string[]) => {
		if (!isEveryone(ids)) setLast(ids);
		onChange(ids);
	};
	return (
		<>
			<div className={`${s.switches} ${s.forLine} ${s.sectionStart}`}>
				<span className={`${s.label} ${s.labelPlain}`}>This event is for:</span>
				<List>
					<ListRow
						title="Everyone"
						trailing={
							<Switch
								label="Everyone"
								on={everyone}
								// One person (or none): everyone's all there is.
								disabled={members.length < 2}
								onChange={(on) => change(on ? [] : last)}
							/>
						}
					/>
				</List>
			</div>
			<div className={s.wrap}>
				{members.map((m) => (
					<PickChip
						key={m.id}
						name={m.name}
						color={m.color}
						on={value.includes(m.id)}
						onClick={() =>
							change(
								value.includes(m.id)
									? value.filter((x) => x !== m.id)
									: // Keep family order so the stripe and names read the same everywhere.
										members.map((x) => x.id).filter((x) => x === m.id || value.includes(x)),
							)
						}
					/>
				))}
			</div>
		</>
	);
}

const SEEN: { id: Visibility; label: string; hint: string }[] = [
	{ id: 'everyone', label: '👥 Everyone', hint: 'The whole family sees it.' },
	{ id: 'busy', label: '⏳ Busy', hint: 'Anyone not on it sees “Busy” at that time, without the details.' },
	{ id: 'private', label: '🔒 Private', hint: "Only the people on it see it (and guardians, for the kids')." },
];

/** Who sees an event: everyone, busy or private (server/privacy.ts). */
function SeenPicker({ value, onChange }: { value: Visibility; onChange: (v: Visibility) => void }) {
	return (
		<>
			<div className={s.label}>Who sees it</div>
			<Segmented
				label="Who sees it"
				value={value}
				onChange={onChange}
				options={SEEN.map(({ id, label }) => ({ id, label }))}
			/>
			<div className={s.seenHint}>{SEEN.find((o) => o.id === value)?.hint}</div>
		</>
	);
}

/** Your alerts on a synced event's summary: each saved as it's picked, or typed and left. */
function EventAlerts({ event }: { event: CalEvent }) {
	const access = usePlansAccess();
	const saved = useEventAlerts(access.reminders).data;
	const set = useSetEventAlert();
	// Not saved: back to what there is.
	const [failed, setFailed] = useState(0);
	if (!access.reminders || event.busy || !saved) return null;
	const over =
		!event.repeats && (event.allDay ? event.start < dayKey(new Date()) : Date.parse(event.start) <= Date.now());
	return (
		<>
			<AlertPick
				key={failed}
				first={saved.filter((a) => a.key === event.planKey).map((a) => a.minutes)}
				onSettle={(from, to) => {
					for (const change of alertChanges(from, to))
						set.mutate({ id: event.id, key: event.planKey, ...change }, { onError: () => setFailed((n) => n + 1) });
				}}
				allDay={event.allDay}
				disabled={over}
			/>
			{set.isError && <div className={s.problem}>Couldn't save: {set.error.message}</div>}
		</>
	);
}

/**
 * iCloud events open as a summary, where you can pick who it's for; Edit event (when iCloud takes
 * edits) opens the full form.
 */
function SyncedEvent({
	event,
	members,
	onClose,
	onEdit,
	locked,
	list,
}: {
	event: CalEvent;
	list: EventList;
	members: Member[];
	onClose: () => void;
	onEdit?: () => void;
	locked?: boolean;
}) {
	// Closing: a tick (lib/haptics), from the ×, Close or Cancel; Sheet does the same for outside and Escape.
	const closing = () => {
		feel('select');
		onClose();
	};
	// Where it comes from (and where changes go).
	const calendar = useCalendars().data?.find((c) => c.id === event.calendarId);
	const google = calendar?.provider === 'google';
	const isFromApp = calendar?.provider === 'app';
	const apps = useCalendarApps(isFromApp).data?.apps;
	const app =
		calendar && isFromApp ? fromApp(calendar.name, apps?.find((a) => a.calendarId === calendar.id)?.app) : null;
	const service = app?.from ?? (google ? 'Google Calendar' : 'iCloud');
	const setPeople = useSetPeople();
	const setVisibility = useSetVisibility();
	// Who it's for and who sees it are locked until Edit; Save applies them to every repeat of this event.
	const [memberIds, setMemberIds] = useState(event.memberIds);
	const [draft, setDraft] = useState<string[] | null>(null);
	const [seen, setSeen] = useState(event.visibility);
	const [seenDraft, setSeenDraft] = useState(event.visibility);
	function save() {
		if (!draft) return;
		if (draft.join() !== memberIds.join()) setPeople.mutate({ id: event.id, memberIds: draft });
		if (seenDraft !== seen) setVisibility.mutate({ id: event.id, visibility: seenDraft });
		// Shown straight away; it's put back (with a message) if the save fails.
		setMemberIds(draft);
		setSeen(seenDraft);
		setDraft(null);
	}
	const people = members.filter((m) => memberIds.includes(m.id));
	// The day large, then its time (or "all day") smaller after it.
	const [day, time] = event.allDay
		? fromDayKey(event.end) > addDays(fromDayKey(event.start), 1)
			? [`${longDate(fromDayKey(event.start))} – ${longDate(addDays(fromDayKey(event.end), -1))}`, '']
			: [longDate(fromDayKey(event.start)), ', all day']
		: dayKey(new Date(event.start)) === dayKey(new Date(event.end))
			? [longDate(new Date(event.start)), `, ${timeLabel(event.start)} – ${timeLabel(event.end)}`]
			: // Over several days: when it starts and when it ends, each with its day.
				[
					longDate(new Date(event.start)),
					`, ${timeLabel(event.start)} – ${longDate(new Date(event.end))}, ${timeLabel(event.end)}`,
				];
	return (
		<>
			<Sheet label={event.title} onClose={onClose} className={sheet.drawer}>
				<header className={sheet.head}>
					<h2 className={sheet.heading}>{event.title}</h2>
					<IconButton label="Close" icon="×" className={sheet.close} onClick={closing} />
				</header>
				<p className={s.when}>
					<span className={s.whenDay}>{day}</span>
					{time}
				</p>
				{draft ? (
					<>
						<WhoPicker members={members} value={draft} onChange={setDraft} />
						<SeenPicker value={seenDraft} onChange={setSeenDraft} />
					</>
				) : (
					<>
						<div className={s.whoRow}>
							<span className={s.sheetLabel}>This event is for:</span>
							<div className={s.wrap}>
								{(people.length ? people : [{ id: 'everyone', name: 'Everyone', color: UNASSIGNED }]).map((m) => (
									<PickChip key={m.id} name={m.name} color={m.color} on />
								))}
							</div>
							{!locked && (
								<Button
									size="sm"
									icon={<PencilIcon />}
									className={s.editWho}
									aria-label="Edit who it's for and who sees it"
									onClick={() => {
										setDraft(memberIds);
										setSeenDraft(seen);
									}}
								>
									Edit
								</Button>
							)}
						</div>
						<div className={s.whoRow}>
							<span className={s.sheetLabel}>This event can be seen by:</span>
							<span>{SEEN.find((o) => o.id === seen)?.label}</span>
						</div>
					</>
				)}
				{setPeople.isError && <div className={s.problem}>Couldn't save: {setPeople.error.message}</div>}
				{setVisibility.isError && <div className={s.problem}>Couldn't save: {setVisibility.error.message}</div>}
				{event.syncState !== 'synced' && (
					<p className={s.pendingNote}>↻ Your change is waiting to be sent to {service}.</p>
				)}
				{locked ? (
					<p className={s.note}>Locked: a parent can unlock (the lock in the left bar) to change it.</p>
				) : (
					<p className={s.note}>
						From {service}. <span className={s.named}>This event is for</span> and{' '}
						<span className={s.named}>this event can be seen by</span> are kept here and apply every time it repeats.
						{onEdit
							? ` Changes to the event itself are sent to ${service}.`
							: app
								? ` ${app.change}`
								: google
									? ' To change the event itself, use Google Calendar.'
									: ' To change the event itself, use Calendar on your iPhone or Mac.'}
					</p>
				)}
				<TravelInfo event={event} locked={locked} />
				<EventForecast event={event} />
				<EventAlerts event={event} />
				<EventReminders event={event} list={list} locked={locked} />
				<div className={`${sheet.actions} ${s.sectionStart} ${onEdit && !draft ? s.closeOrEdit : ''}`}>
					{onEdit && !draft && <Button onClick={onEdit}>Edit event</Button>}
					<span className={sheet.spacer} />
					{draft ? (
						<>
							<Button onClick={() => setDraft(null)}>Cancel</Button>
							<Button variant="primary" onClick={save} disabled={setPeople.isPending}>
								Save
							</Button>
						</>
					) : (
						<Button variant="primary" haptic="select" onClick={onClose} autoFocus>
							Close
						</Button>
					)}
				</div>
			</Sheet>
		</>
	);
}

export default function EventDialog(props: Props) {
	const [editing, setEditing] = useState(false);
	// Kept here: the summary and the form both show it.
	const list = useEventList(props.event);
	// Synced events are changed here only in calendars that take changes (iCloud's, and Google's the person can change).
	const calendar = useCalendars().data?.find((c) => c.id === props.event?.calendarId);
	// Locked: any event is just shown. Otherwise an iCloud event is shown first, with Edit.
	if (props.event && (props.locked || (props.event.calendarId !== 'local' && !editing))) {
		return (
			<SyncedEvent
				event={props.event}
				members={props.members}
				onClose={props.onClose}
				locked={props.locked}
				list={list}
				onEdit={props.canEditSynced && calendar?.writable && !props.locked ? () => setEditing(true) : undefined}
			/>
		);
	}
	return <EventForm {...props} list={list} />;
}

function EventForm({
	day,
	event,
	members,
	onSave,
	onDelete,
	onClose,
	canEditSynced,
	special: newSpecial,
	list,
}: Props & { list: EventList }) {
	// Closing: a tick (lib/haptics), from the ×, Close or Cancel; Sheet does the same for outside and Escape.
	const closing = () => {
		feel('select');
		onClose();
	};
	const setSpecial = useSetSpecial();
	// Form starts from the event being edited, or a one-hour slot on the tapped day.
	// The parent remounts this dialog (via key) for each open, so initial state is enough.
	// Its times are on its own clock; a repeating one's on this device's, as moving it is by the day opened.
	const firstZone = (!event?.repeats && !event?.allDay && event?.timeZone) || deviceZone();
	const [zone, setZone] = useState(firstZone);
	const instant = (d: string, t: string) => instantIn(d, t, zone);
	const was =
		event && !event.allDay ? { start: clockIn(event.start, firstZone), end: clockIn(event.end, firstZone) } : null;
	const firstDate = event ? (was ? was.start.day : event.start) : day;
	const [title, setTitle] = useState(event?.title ?? '');
	const [memberIds, setMemberIds] = useState<string[]>(
		event ? event.memberIds : newSpecial ? [] : members.slice(0, 1).map((m) => m.id),
	);
	const [allDay, setAllDay] = useState(event?.allDay ?? !!newSpecial);
	const [date, setDateOnly] = useState(firstDate);
	// The day it ends: for an all-day event the last day it's on (stored exclusive, shown inclusive), for a
	// timed one the day of its end time. Several days apart for something that spans them.
	const [lastDate, setLastDate] = useState(
		event ? (was ? was.end.day : dayKey(addDays(fromDayKey(event.end), -1))) : firstDate,
	);
	/** A new start day carries the end along with it, so the event keeps its length. */
	const setDate = (next: string) => {
		if (!next) return;
		const moved = Math.round((fromDayKey(next).getTime() - fromDayKey(date).getTime()) / 86_400_000);
		setDateOnly(next);
		setLastDate(dayKey(addDays(fromDayKey(lastDate), moved)));
	};
	const [startTime, setStartTime] = useState(was?.start.time ?? '09:00');
	const [endTime, setEndTime] = useState(was?.end.time ?? '10:00');
	const [location, setLocation] = useState(event?.location ?? '');
	const [notes, setNotes] = useState(event?.notes ?? '');
	const [keepPhoto, setKeepPhoto] = useState(true);
	// A special day: a countdown on the kids' Today (the ones it's for, or all of them).
	const [special, setSpecialDay] = useState(event?.special ?? !!newSpecial);
	const target = useNewEventCalendar(!event && !!canEditSynced);
	// How it repeats: a new one, in any calendar but a phone's whose app can't make it yet; one
	// that's there, unless it's for its own calendar to change. Changed, it's from the day opened on.
	// An iCloud or Google one's is asked of its calendar as the form opens.
	const synced = !!event && event.calendarId !== 'local';
	const asked = useEventRule(synced ? event.id : undefined);
	const onPhone = useCalendars().data?.find((c) => c.id === event?.calendarId)?.provider === 'phone';
	const rule = synced ? asked.data : event && { repeat: event.repeat, why: null };
	const wasRepeat = rule?.repeat ? fromRepeat(rule.repeat) : null;
	const [repeatPick, setRepeat] = useState<RepeatDraft | null | undefined>(undefined);
	const repeat = repeatPick === undefined ? wasRepeat : repeatPick;
	const canRepeat = event
		? !!rule && !rule.why
		: target.chosen === 'local' || !!target.options.find((c) => c.id === target.chosen)?.repeats;
	const newRepeats = canRepeat && repeat !== null;
	const repeatChanged = !!event && canRepeat && !sameRepeat(repeat, wasRepeat, date);
	// Your alerts on it: as picked, else as it was. Nothing to pick on a one-off that's started.
	const access = usePlansAccess();
	const savedAlerts = useEventAlerts(!!event && access.reminders).data;
	const setEventAlert = useSetEventAlert();
	const [alerts, setAlerts] = useState<{ from: number[]; to: number[] } | null>(null);
	const alertOver =
		!(event?.repeats && !repeatChanged) &&
		!newRepeats &&
		(allDay ? date < dayKey(new Date()) : !!startTime && Date.parse(instant(date, startTime)) <= Date.now());
	// A new event's list and reminders, saved with it.
	const [reminders, setReminders] = useState<NewReminder[]>([]);
	const [specialInfo, setSpecialInfo] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	// A repeating event asks "this day or every day?" before saving.
	const [askScope, setAskScope] = useState<EventInput | null>(null);
	const repeating = !!event?.repeats;

	const problem = !title.trim()
		? 'Add a title'
		: allDay && lastDate < date
			? 'It ends before it starts'
			: !allDay && instant(lastDate, endTime) <= instant(date, startTime)
				? 'It ends before it starts'
				: null;
	const repeatWrong = newRepeats && (!event || repeatChanged) && repeatProblem(repeat, date);

	function submit(e: FormEvent) {
		e.preventDefault();
		if (problem || repeatWrong) return;
		const t = title.trim();
		const place = location.trim() || null;
		// Only new events choose a calendar.
		const where: Pick<EventInput, 'calendarId' | 'special' | 'notes' | 'photoId' | 'checklist' | 'alerts' | 'repeat'> =
			event ? {} : target.forSave();
		// A new event says it's special when it's made; an existing one changes it on its own.
		if (!event && special) where.special = true;
		// Made all day: by the day.
		const alertsNow = [...new Set((alerts?.to ?? []).map((m) => (allDay ? wholeDays(m) : m)))];
		if (!event && alertsNow.length && !alertOver) where.alerts = alertsNow;
		if (event && alerts)
			for (const change of alertChanges(alerts.from, alertsNow))
				setEventAlert.mutate({ id: event.id, key: event.planKey, ...change });
		if (event ? repeatChanged : newRepeats) where.repeat = repeat && toRepeat(repeat, date, zone);
		if (!event && reminders.length) where.checklist = reminders;
		if (event && special !== event.special) setSpecial.mutate({ id: event.id, special });
		// Notes (an iCloud or Google event's go there too), only when changed; the flyer, when taken off.
		const nextNotes = notes.trim() || null;
		if (!event || nextNotes !== (event.notes ?? null)) where.notes = nextNotes;
		if (!keepPhoto) where.photoId = null;
		const newTimes =
			!event ||
			event.allDay ||
			Date.parse(instant(date, startTime)) !== Date.parse(event.start) ||
			Date.parse(instant(lastDate, endTime)) !== Date.parse(event.end) ||
			zone !== firstZone;
		const input: EventInput = allDay
			? {
					title: t,
					memberIds,
					allDay,
					start: date,
					end: dayKey(addDays(fromDayKey(lastDate), 1)),
					location: place,
					...where,
				}
			: {
					title: t,
					memberIds,
					allDay,
					start: instant(date, startTime),
					end: instant(lastDate, endTime),
					location: place,
					// Sent with new times. A repeating one keeps its own.
					...(newTimes ? { timeZone: event?.repeats ? (event.timeZone ?? zone) : zone } : {}),
					...where,
				};
		if (repeating) setAskScope(input);
		else onSave(input);
	}

	return (
		<>
			<Sheet label={event ? 'Edit event' : 'New event'} onClose={onClose} onSubmit={submit} className={sheet.drawer}>
				<header className={sheet.head}>
					<h2 className={`${sheet.heading} ${s.formTitle}`}>{event ? 'Edit event' : 'New event'}</h2>
					<IconButton label="Close" icon="×" className={sheet.close} onClick={closing} />
				</header>

				<div className={s.form}>
					<input
						className={s.title}
						placeholder="What's happening?"
						value={title}
						maxLength={200}
						autoFocus={!event}
						onChange={(e) => setTitle(e.target.value)}
					/>

					<div className={s.switches}>
						<List>
							<ListRow title="All day" trailing={<Switch on={allDay} onChange={setAllDay} label="All day" />} />
						</List>
						<div>
							<List>
								<ListRow
									title={
										<span className={s.infoTitle}>
											Special day
											<InfoButton
												about="Special day"
												open={specialInfo}
												onToggle={() => setSpecialInfo(!specialInfo)}
											/>
										</span>
									}
									trailing={<Switch on={special} onChange={setSpecialDay} label="Special day" />}
								/>
							</List>
							{specialInfo && <p className={s.switchNote}>Adds a countdown on Today page</p>}
						</div>
					</div>
					<div className={`${s.when} ${allDay ? s.whenDays : ''}`}>
						<span className={s.whenLabel}>Starts</span>
						<DateInput value={date} aria-label="Starts" onChange={(e) => setDate(e.target.value)} />
						{!allDay && (
							<TimeInput
								step={300}
								aria-label="Start time"
								value={startTime}
								onChange={(e) => setStartTime(e.target.value)}
							/>
						)}
						<span className={s.whenLabel}>Ends</span>
						<DateInput
							value={lastDate}
							min={date}
							aria-label="Ends"
							onChange={(e) => e.target.value && setLastDate(e.target.value)}
						/>
						{!allDay && (
							<TimeInput
								step={300}
								aria-label="End time"
								value={endTime}
								onChange={(e) => setEndTime(e.target.value)}
							/>
						)}
					</div>

					{!allDay && !event?.repeats && (
						<ZonePick
							value={zone}
							onChange={setZone}
							start={date && startTime ? instant(date, startTime) : undefined}
						/>
					)}

					{problem && title && <div className={s.problem}>{problem}</div>}

					{canRepeat && <RepeatPick value={repeat} onChange={setRepeat} day={date} />}
					{synced && !canRepeat && (
						<div className={s.pickRow}>
							<span className={s.whenLabel}>Recurring</span>
							<span className={s.ruleNote}>
								{rule?.why ?? (asked.error ? "Its calendar couldn't be reached to ask." : 'Asking its calendar…')}
							</span>
						</div>
					)}
					{access.reminders && !event?.busy && (!event || savedAlerts) && (
						<AlertPick
							first={event ? savedAlerts!.filter((a) => a.key === event.planKey).map((a) => a.minutes) : []}
							onChange={(from, to) => setAlerts({ from, to })}
							allDay={allDay}
							disabled={alertOver}
						/>
					)}
					{event ? (
						<EventReminders event={event} list={list} />
					) : (
						<NewEventReminders
							day={date}
							start={allDay || !startTime ? undefined : instant(date, startTime)}
							repeats={newRepeats}
							onChange={setReminders}
						/>
					)}

					<WhoPicker members={members} value={memberIds} onChange={setMemberIds} />

					<CalendarPick target={target} className={s.calendarPick} />

					<AddressInput value={location} onChange={setLocation} />
					{/* The saved address as a link for directions, and its travel time. */}
					{event?.location && event.location === location.trim() && <TravelInfo event={event} />}
					{event?.location && event.location === location.trim() && <EventForecast event={event} />}

					<textarea
						className={s.notes}
						placeholder="Notes"
						aria-label="Notes"
						value={notes}
						maxLength={4000}
						rows={Math.min(8, Math.max(3, notes.split('\n').length))}
						onChange={(e) => setNotes(e.target.value)}
					/>
					{event?.photoUrl && keepPhoto && (
						// The flyer it was read from (Snap it): tap for the full photo.
						<div className={s.flyer}>
							<a href={event.photoUrl} target="_blank" rel="noreferrer">
								<img src={event.photoUrl} alt="The flyer" />
							</a>
							<Button onClick={() => setKeepPhoto(false)}>Remove photo</Button>
						</div>
					)}

					{event && (event.calendarId !== 'local' || event.repeats) && (
						<p className={s.note}>
							{event.repeats && (
								<strong>This event repeats: you'll choose this day or every day when you save. </strong>
							)}
							{event.calendarId !== 'local' && 'Saved here now and sent to iCloud shortly. '}Who it's for applies every
							time it repeats.
						</p>
					)}

					{askScope ? (
						// Like the iPhone: this day only, or every day it repeats.
						<div className={s.scopeAsk}>
							<span className={s.scopeQuestion}>
								{repeatChanged
									? repeat
										? `How it repeats changes from this day on. Earlier days stay as they are.${synced && !onPhone && event.repeats ? ' Later days changed or skipped on their own start over.' : ''}`
										: 'It stops repeating: every day after this one goes. Earlier days stay as they are.'
									: 'This event repeats. Save the change for:'}
							</span>
							<div className={sheet.actions}>
								<Button onClick={() => setAskScope(null)}>Back</Button>
								<span className={sheet.spacer} />
								{!repeatChanged && <Button onClick={() => onSave({ ...askScope, scope: 'one' })}>This day only</Button>}
								<Button
									variant="primary"
									disabled={!repeatChanged && event!.calendarId !== 'local' && askScope.allDay !== event!.allDay}
									title={
										event!.calendarId !== 'local' && askScope.allDay !== event!.allDay
											? 'Change all day for every repeat on your phone'
											: undefined
									}
									onClick={() => onSave({ ...askScope, scope: 'all' })}
								>
									{repeatChanged ? 'Save' : 'Every day'}
								</Button>
							</div>
						</div>
					) : confirmDelete && repeating ? (
						<div className={s.scopeAsk}>
							<span className={s.scopeQuestion}>Delete this event:</span>
							<div className={sheet.actions}>
								<Button onClick={() => setConfirmDelete(false)}>Back</Button>
								<span className={sheet.spacer} />
								<Button variant="danger" haptic="warn" onClick={() => onDelete(event!, 'one')}>
									This day only
								</Button>
								<Button variant="danger" haptic="warn" onClick={() => onDelete(event!, 'all')}>
									Every day
								</Button>
							</div>
						</div>
					) : (
						<div className={`${sheet.actions} ${s.sectionStart}`}>
							{event && (
								<Button variant="danger" onClick={() => setConfirmDelete(true)}>
									Delete
								</Button>
							)}
							<span className={sheet.spacer} />
							<Button onClick={closing}>Cancel</Button>
							<Button variant="primary" type="submit" disabled={!!problem || !!repeatWrong}>
								Save
							</Button>
						</div>
					)}
				</div>
			</Sheet>
			{/* A one-off event: asked over the form (a repeating one asks which days, above). */}
			{event && confirmDelete && !repeating && (
				<ConfirmDialog
					title={`Delete ${event.title}?`}
					confirmLabel="Delete"
					onCancel={() => setConfirmDelete(false)}
					onConfirm={() => onDelete(event)}
				/>
			)}
		</>
	);
}
