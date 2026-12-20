import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { NEEDS_INTERNET, useOnline } from '../../lib/useOnline';
import SeePlans from '../settings/SeePlans';
import { api, needsPremium, SprigError, UploadRefused } from '../../lib/api';
import { textOn, UNASSIGNED } from '../../lib/color';
import ZonePick from '../calendar/ZonePick';
import { instantIn } from '../../lib/timeZones';
import { addDays, dayKey, deviceZone, fromDayKey, hhmm, toInstant } from '../../lib/dates';
import { isDay } from '../../lib/lists';
import { flyerTask, flyerType, namePrefix, switchFlyer, withPrefix, type FlyerType } from '../../lib/flyerType';
import { flyerImage, uploadFlyer } from '../../lib/photos';
import { SAY_AGAIN } from '../../lib/useHotAction';
import { alreadyRead, keepRead } from '../../lib/readOnce';
import { useStop } from '../../lib/useStop';
import { isApp } from '../../lib/native';
import { canListen, endedText, listen, listensByItself, type Listening } from '../../lib/speech';
import { useAuthStatus, useHomeZone, useLists, useSmartLimit } from '../../lib/queries';
import LimitNote from '../settings/LimitNote';
import { HOUSEHOLD, TIMES, type TaskKind } from '../../lib/tasks';
import { Chip } from '../ui/Chip';
import { Segmented } from '../ui/Segmented';
import type { Member, Proposal, TaskTime } from '../../lib/types';
import DateInput, { TimeInput } from '../ui/DateInput';
import { CalendarPick, useNewEventCalendar } from '../calendar/CalendarPick';
import sheet from '../ui/styles/Sheet.module.css';
import s from './Capture.module.css';
import { isKid, firstName } from '../../lib/people';
import Sheet from '../ui/Sheet';
import { Button } from '../ui/Button';
import { Input, TextArea } from '../ui/Field';
import { CloseButton } from '../ui/CloseButton';

/** A card being checked: the proposal, in the shape the fields edit. */
interface Card {
	id: number;
	kind: Proposal['kind'];
	/** Todo: which section it goes in. */
	type: TaskKind;
	/** Todo, daily: its weekdays, and part of the day. */
	days: number[];
	part: TaskTime | null;
	title: string;
	/** Item: its list. */
	list: string;
	/** YYYY-MM-DD; empty: none (an item with no when). */
	day: string;
	/** HH:MM; empty: any time that day (an item), all day (an event). */
	time: string;
	endDay: string;
	endTime: string;
	who: string[];
	/** A flyer's: who it was for as an event, while it's switched to something else. */
	eventWho?: string[];
	location: string | null;
	/** Event: the time zone its times are in. */
	zone: string;
	/** Event: other details, from the flyer or what was said. */
	notes: string;
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const nextDay = (d: string) => dayKey(addDays(fromDayKey(d), 1));
const prevDay = (d: string) => dayKey(addDays(fromDayKey(d), -1));

function toCard(p: Proposal, id: number): Card {
	const base = {
		id,
		kind: p.kind,
		type: 'task' as TaskKind,
		days: EVERY_DAY,
		part: null,
		title: p.title,
		list: '',
		day: '',
		time: '',
		endDay: '',
		endTime: '',
		who: [] as string[],
		location: null,
		zone: deviceZone(),
		notes: '',
	};
	if (p.kind === 'item') {
		const due = p.due;
		return {
			...base,
			list: p.list,
			who: p.memberId ? [p.memberId] : [],
			day: due ? (isDay(due) ? due : dayKey(new Date(due))) : '',
			time: due && !isDay(due) ? hhmm(due) : '',
		};
	}
	if (p.kind === 'event') {
		return p.allDay
			? { ...base, who: p.memberIds, location: p.location, notes: p.notes ?? '', day: p.start, endDay: prevDay(p.end) }
			: {
					...base,
					who: p.memberIds,
					location: p.location,
					notes: p.notes ?? '',
					day: dayKey(new Date(p.start)),
					time: hhmm(p.start),
					endDay: dayKey(new Date(p.end)),
					endTime: hhmm(p.end),
				};
	}
	if (p.kind === 'todo') {
		const { type, days, part } = p;
		return { ...base, type, days, part, who: p.owner ? [p.owner] : [], day: p.day ?? '', time: p.time ?? '' };
	}
	return { ...base, who: [p.memberId], day: p.day };
}

/** What a card still needs before it can be added (null: nothing). */
function needs(c: Card) {
	if (!c.title.trim()) return 'Add a title';
	if (c.kind === 'item') return null;
	// Switched from an event or a list item, which can be longer.
	if (c.kind !== 'event' && c.title.trim().length > 80) return 'Shorten the title';
	if (c.kind !== 'todo')
		return !c.day ? 'Pick the day' : c.kind === 'task' && !c.who.length ? "Pick who it's for" : null;
	if (!c.who.length) return "Pick who it's for";
	const now = new Date();
	if (c.type === 'daily') return c.days.length ? null : 'Pick at least one day';
	if (c.type === 'task') return c.day && c.day < dayKey(now) ? 'Pick a day from today on' : null;
	if (!c.day || !c.time) return 'Pick the day and time';
	return `${c.day} ${c.time}` <= `${dayKey(now)} ${hhmm(now.toISOString())}`
		? 'Pick a time that’s still to come'
		: null;
}

/**
 * Adds one card through the usual routes (the server checks it like any other add). flyer: the
 * flyer's photo id, uploaded the first time an event needs it.
 */
async function addCard(
	c: Card,
	lists: { id: string; title: string }[],
	flyer?: () => Promise<string | null>,
	calendar: { calendarId?: string } = {},
) {
	const title = c.title.trim();
	if (c.kind === 'item') {
		let list = lists.find((l) => l.title.toLowerCase() === c.list.trim().toLowerCase());
		if (!list)
			list = (await api.addList(c.list.trim() || 'To do')).find(
				(l) => l.title.toLowerCase() === (c.list.trim() || 'To do').toLowerCase(),
			);
		if (!list) throw new SprigError(`Couldn't make the list ${c.list}`);
		await api.addListItem(list.id, {
			title,
			due: c.day ? (c.time ? toInstant(c.day, c.time) : c.day) : null,
			memberId: c.who[0] ?? null,
		});
	} else if (c.kind === 'event') {
		const endDay = c.endDay && c.endDay >= c.day ? c.endDay : c.day;
		// In the calendar picked (as the event form remembers it), so it reaches the phones.
		const extra = {
			location: c.location,
			notes: c.notes.trim() || null,
			photoId: flyer ? await flyer() : null,
			...calendar,
		};
		if (!c.time) {
			await api.addEvent({ title, memberIds: c.who, allDay: true, start: c.day, end: nextDay(endDay), ...extra });
		} else {
			const start = instantIn(c.day, c.time, c.zone);
			const end = c.endTime ? instantIn(endDay, c.endTime, c.zone) : '';
			await api.addEvent({
				title,
				memberIds: c.who,
				allDay: false,
				start,
				timeZone: c.zone,
				...extra,
				end: end > start ? end : new Date(Date.parse(start) + 3_600_000).toISOString(),
			});
		}
	} else if (c.kind === 'todo') {
		const once = c.type !== 'daily';
		const household = c.who[0] === HOUSEHOLD;
		await api.addTask({
			title,
			memberId: household ? null : c.who[0],
			household,
			days: once ? EVERY_DAY : c.days,
			time: once ? null : c.part,
			category: 'non_negotiable',
			required: true,
			points: 0,
			icon: null,
			once,
			dueBy: once ? c.day || null : null,
			alert: c.type === 'task' ? null : c.time || null,
		});
	} else {
		await api.addTask({
			title,
			memberId: c.who[0],
			days: EVERY_DAY,
			time: null,
			category: 'chores',
			required: true,
			points: 0,
			icon: null,
			dueBy: c.day,
			household: false,
			alert: null,
		});
	}
}

/** The most Say it takes (shared/capture.ts). */
const MOST = 2000;

const MicIcon = () => (
	<svg viewBox="0 0 24 24" aria-hidden="true">
		<path d="M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
	</svg>
);

const KIND: Record<Proposal['kind'], { icon: string; word: string }> = {
	item: { icon: '📝', word: 'List' },
	event: { icon: '📅', word: 'Event' },
	task: { icon: '⭐', word: 'Kid task' },
	todo: { icon: '☑️', word: 'Task' },
};
const TYPES: Record<TaskKind, { icon: string; word: string }> = {
	daily: { icon: '🔁', word: 'Daily' },
	reminder: { icon: '🔔', word: 'Reminder' },
	task: KIND.todo,
};
/** The weekdays' letters, Sunday first, in the display's language. */
const LETTERS = EVERY_DAY.map((d) => new Date(2023, 0, 1 + d).toLocaleDateString([], { weekday: 'short' }));

type Person = Pick<Member, 'id' | 'name' | 'color'>;

interface Props {
	/** A flyer's photo to read; without it, Say it. */
	photo?: File;
	/** Say it: start listening as it opens, where that's allowed (the iPhone app). */
	listenNow?: boolean;
	members: Member[];
	/** A flyer from Snap it: back to its photo, to pick recipe instead or retake it. */
	onBack?: () => void;
	onClose: () => void;
	/** After adding: what to tell them. */
	onAdded: (text: string) => void;
}

/**
 * Say it (talk, or type) or a flyer (from Snap it, or dropped): Sprig works out what to add, then shows each as a card to
 * change or leave out. Nothing is added until Add.
 */
export default function CaptureSheet({ photo, listenNow, members, onBack, onClose, onAdded }: Props) {
	const qc = useQueryClient();
	const lists = useLists().data ?? [];
	const kids = members.filter(isKid);
	// Who a Daily, Reminder or Task can be for: a grown-up or the household (Daily: a kid too).
	const owners: Person[] = [
		...members.filter((m) => !isKid(m)),
		{ id: HOUSEHOLD, name: 'Household', color: UNASSIGNED },
	];
	const auth = useAuthStatus().data;
	const me = auth?.signedIn ? owners.find((m) => m.id === auth.memberId)?.id : undefined;
	/** A guess put right: to a list item, or to one of a task list's sections. */
	function retype(c: Card, to: TaskKind | 'item') {
		if (to === 'item') {
			// A list item is one person's at most.
			return set(c.id, {
				kind: 'item',
				list: c.list || 'To do',
				who: c.who.filter((w) => w !== HOUSEHOLD).slice(0, 1),
			});
		}
		const can = to === 'daily' ? [...owners, ...kids] : owners;
		const kept = c.who.filter((w) => can.some((m) => m.id === w)).slice(0, 1);
		set(c.id, {
			kind: 'todo',
			type: to,
			who: kept.length ? kept : me ? [me] : [],
			time: to === 'reminder' && c.day ? c.time || '08:00' : c.time,
		});
	}
	const stop = useStop();
	const [text, setText] = useState('');
	const [mic, setMic] = useState<'off' | 'starting' | 'on'>('off');
	const listening = mic !== 'off';
	// Why it stopped listening, when that's worth saying.
	const [said, setSaid] = useState<string | null>(null);
	const [working, setWorking] = useState(!!photo);
	const [error, setError] = useState<string | null>(null);
	// It's a Free plan's limit: See plans goes with it.
	const [limit, setLimit] = useState(false);
	// The month's Say it and flyers, said before starting; once used, nothing is sent.
	const smart = useSmartLimit();
	const usedUp = smart?.state === 'used';
	const usedUpNow = useRef(usedUp);
	usedUpNow.current = usedUp;
	const online = useOnline();
	const [cards, setCards] = useState<Card[] | null>(null);
	// A flyer's events, all at once: who they're for, and what their names start with.
	const [allWho, setAllWho] = useState<string[]>([]);
	const [prefix, setPrefix] = useState('');
	// Typed (or cleared) by hand: picking people no longer fills it in.
	const [prefixTyped, setPrefixTyped] = useState(false);
	const [adding, setAdding] = useState(false);
	// Some were added (and some couldn't be): going back would add those again.
	const [someAdded, setSomeAdded] = useState(false);
	const rec = useRef<Listening | null>(null);
	// The flyer's photo, uploaded once for all its events (and kept if one fails, for trying again).
	const flyerId = useRef<Promise<string | null> | null>(null);
	// No room to keep it: the events are added without it, and that's said.
	const photoRefused = useRef(false);
	// Made here rather than in a memo, so a remount (React's dev mode) never keeps a revoked one.
	const [preview, setPreview] = useState<string | null>(null);
	useEffect(() => {
		if (!photo) return;
		const url = URL.createObjectURL(photo);
		setPreview(url);
		return () => URL.revokeObjectURL(url);
	}, [photo]);
	function flyer() {
		flyerId.current ??= uploadFlyer(photo!).then(
			(p) => p.id,
			(e) => {
				if (e instanceof UploadRefused) {
					photoRefused.current = true;
					return null;
				}
				flyerId.current = null;
				throw e;
			},
		);
		return flyerId.current;
	}

	async function understand(input: Parameters<typeof api.capture>[0]) {
		const signal = stop();
		setWorking(true);
		setError(null);
		setLimit(false);
		try {
			const { proposals } = await api.capture(input, signal);
			if (photo && proposals.length) keepRead('flyer', [photo], proposals);
			setCards(proposals.map(toCard));
		} catch (e) {
			if (signal.aborted) return;
			setError(e instanceof Error ? e.message : String(e));
			setLimit(needsPremium(e));
		} finally {
			if (!signal.aborted) setWorking(false);
		}
	}

	// A flyer: read straight away (not when the month's are used: the note says so).
	useEffect(() => {
		if (!photo) return;
		const before = alreadyRead<Proposal[]>('flyer', [photo]);
		if (before) {
			setWorking(false);
			return setCards(before.map(toCard));
		}
		if (usedUpNow.current) return setWorking(false);
		let live = true;
		flyerImage(photo).then(
			(image) => {
				if (live) void understand({ image });
			},
			(e) => {
				setWorking(false);
				setError(e instanceof Error ? e.message : String(e));
			},
		);
		return () => {
			live = false;
		};
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [photo]);

	function talk() {
		if (rec.current) return rec.current.stop();
		const before = text ? `${text.trim()} ` : '';
		let heard = false;
		setMic('starting');
		setSaid(null);
		rec.current = listen({
			onListening: () => setMic('on'),
			onText: (words) => {
				heard ||= !!words.trim();
				setText(before + words);
			},
			onEnd: (why) => {
				rec.current = null;
				setMic('off');
				setSaid(endedText(why, heard, isApp));
			},
		});
	}
	function hush() {
		rec.current?.cancel();
		rec.current = null;
		setMic('off');
	}
	// Opened by a hot action (the icon): straight to listening, and let go of the microphone on closing.
	useEffect(() => {
		if (listenNow && listensByItself() && !usedUpNow.current) talk();
		return hush;
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Picked again from outside with this open: listen again (not once there are cards to check).
	useEffect(() => {
		const again = () => !rec.current && !cards && !photo && !working && !usedUp && listensByItself() && talk();
		window.addEventListener(SAY_AGAIN, again);
		return () => window.removeEventListener(SAY_AGAIN, again);
	});

	const set = (id: number, patch: Partial<Card>) =>
		setCards((cs) => cs?.map((c) => (c.id === id ? { ...c, ...patch } : c)) ?? null);
	// Where its events go: the same calendar the event form uses.
	const target = useNewEventCalendar();
	// Its time zone shows only when it might not be this device's: it's somewhere, or we're away from home.
	const homeZone = useHomeZone(!!cards?.some((c) => c.kind === 'event'));
	const away = !!homeZone && homeZone !== deviceZone();
	const ready = (cards ?? []).filter((c) => !needs(c));
	const events = (cards ?? []).filter((c) => c.kind === 'event');
	// Only for a flyer with a few events (a season of games), where picking each card's people is a chore.
	const forAll = !!photo && events.length >= 2;
	const startWith = forAll ? prefix : '';
	function pickAll(who: string[]) {
		setAllWho(who);
		setCards((cs) => cs?.map((c) => (c.kind === 'event' ? { ...c, who } : c)) ?? null);
		if (!prefixTyped) setPrefix(namePrefix(members.filter((m) => who.includes(m.id)).map((m) => firstName(m.name))));
	}

	async function addAll() {
		if (!cards) return;
		setAdding(true);
		setError(null);
		const left: Card[] = [];
		let added = 0;
		const calendar = ready.some((c) => c.kind === 'event') ? target.forSave() : {};
		for (const c of ready) {
			try {
				const named = c.kind === 'event' ? { ...c, title: withPrefix(c.title.trim(), startWith) } : c;
				await addCard(named, lists, photo ? flyer : undefined, calendar);
				added++;
			} catch (e) {
				left.push(c);
				setError(e instanceof Error ? e.message : String(e));
			}
		}
		await qc.invalidateQueries();
		setAdding(false);
		if (added) setSomeAdded(true);
		if (left.length) setCards(left);
		else {
			const what = added === 1 ? 'Added 1 thing' : `Added ${added} things`;
			onAdded(photoRefused.current ? `${what}, but there wasn't room to keep the flyer's photo` : what);
			onClose();
		}
	}

	const whoPick = (
		c: Card,
		people: Person[],
		one: boolean,
		pick: (who: string[]) => void = (who) => set(c.id, { who }),
	) => (
		<div className={s.who} role="group" aria-label="Who it's for">
			{people.map((m) => {
				const on = c.who.includes(m.id);
				return (
					<button
						key={m.id}
						type="button"
						className={s.person}
						aria-pressed={on}
						style={on ? { background: m.color, borderColor: m.color, color: textOn(m.color) } : undefined}
						onClick={() => pick(one ? (on ? [] : [m.id]) : on ? c.who.filter((w) => w !== m.id) : [...c.who, m.id])}
					>
						{firstName(m.name)}
					</button>
				);
			})}
		</div>
	);

	const head = (c: Card) =>
		c.kind !== 'todo'
			? photo && c.kind === 'item' && c.day
				? { icon: KIND.item.icon, word: 'Reminder' }
				: KIND[c.kind]
			: kids.some((k) => c.who.includes(k.id))
				? KIND.task
				: TYPES[c.type];

	return (
		<>
			<Sheet label={photo ? 'Add a flyer' : 'Say it'} onClose={onClose} className={`${s.capture} ${sheet.bottom}`}>
				<header className={sheet.head}>
					<h2 className={sheet.heading}>{cards ? 'Add these?' : photo ? 'Add a flyer' : 'Say it'}</h2>
					<CloseButton onClick={onClose} />
				</header>

				{!cards && !error && <LimitNote limit={smart} />}
				{!cards && !photo && (
					<form
						className={s.say}
						onSubmit={(e) => {
							e.preventDefault();
							hush();
							if (text.trim()) void understand({ text, tasks: true });
						}}
					>
						{canListen() && (
							<button
								type="button"
								className={`${s.mic} ${mic === 'on' ? s.listening : ''}`}
								disabled={usedUp && !listening}
								onClick={talk}
								aria-label={listening ? 'Stop listening' : 'Tap to talk'}
								aria-pressed={listening}
							>
								<MicIcon />
							</button>
						)}
						<p className={s.hint}>
							{mic === 'starting'
								? 'Getting ready to listen…'
								: listening
									? "Listening… tap again when you're done."
									: canListen()
										? 'Tap to talk, or type.'
										: 'Type, or use the 🎤 on your keyboard.'}
						</p>
						{said && (
							<p className={s.error} role="status">
								{said}
							</p>
						)}
						<TextArea
							className={s.text}
							value={text}
							onChange={(e) => setText(e.target.value)}
							rows={3}
							maxLength={MOST}
							placeholder={
								'"Remind me to call the dentist Friday at 10"\n"Add milk and eggs to Groceries"\n"I need to fix the gate"'
							}
							aria-label="What to add"
						/>
						{text.length > MOST && (
							<p className={s.error}>That's more than Sprig can take at once. Shorten it, or say it in two goes.</p>
						)}
						<div className={sheet.actions}>
							<span className={sheet.spacer} />
							<Button
								variant="primary"
								type="submit"
								disabled={!text.trim() || text.length > MOST || working || !online || usedUp}
							>
								{working ? 'Working it out…' : 'Go'}
							</Button>
						</div>
					</form>
				)}

				{!cards && photo && working && <p className={s.hint}>Reading the flyer…</p>}
				{!online && !cards && <p className={s.error}>{NEEDS_INTERNET}</p>}
				{error && <p className={s.error}>{error}</p>}
				{error && limit && <SeePlans />}
				{onBack && !adding && !someAdded && (
					<Button variant="link" size="sm" onClick={onBack}>
						‹ Back to the photo
					</Button>
				)}

				{cards && cards.length === 0 && (
					<p className={s.hint}>
						{photo
							? "Sprig didn't find any dates or things to add on that photo."
							: 'Sprig didn\'t catch anything to add. Try "Add milk to Groceries".'}
					</p>
				)}
				{cards && cards.some((c) => c.kind === 'event') && preview && (
					<p className={s.kept}>
						<img src={preview} alt="" />
						The photo is saved with the events, in their notes.
					</p>
				)}
				{forAll && (
					<section className={s.forAll} aria-label="All the events">
						<span className={s.kind}>All {events.length} events</span>
						{whoPick({ ...events[0], who: allWho }, members, false, pickAll)}
						<label className={s.field}>
							<span>Start each name with</span>
							<Input
								value={prefix}
								onChange={(e) => {
									setPrefix(e.target.value);
									setPrefixTyped(true);
								}}
								maxLength={60}
								placeholder="Tayen - "
							/>
						</label>
					</section>
				)}
				{cards && cards.length > 0 && (
					<ul className={s.cards}>
						{cards.map((c) => (
							<li key={c.id} className={s.card}>
								<div className={s.cardHead}>
									<span className={s.kind}>
										<span aria-hidden="true">{head(c).icon}</span> {head(c).word}
									</span>
									<button
										type="button"
										className={s.drop}
										onClick={() => setCards(cards.filter((x) => x.id !== c.id))}
										aria-label={`Leave out ${c.title}`}
									>
										×
									</button>
								</div>
								{photo && (
									<Segmented
										label="What it is"
										value={flyerType(c)}
										onChange={(to: FlyerType) =>
											set(
												c.id,
												switchFlyer(c, to, {
													kids: kids.map((k) => k.id),
													owners: owners.map((o) => o.id),
													household: HOUSEHOLD,
													me,
												}),
											)
										}
										options={[
											{ id: 'event', label: 'Event' },
											{ id: 'item', label: 'List' },
											{ id: 'task', label: 'Task' },
										]}
									/>
								)}
								{!photo && (c.kind === 'item' || c.kind === 'todo') && (
									<Segmented
										label="What it is"
										value={c.kind === 'item' ? 'item' : c.type}
										onChange={(to: TaskKind | 'item') => retype(c, to)}
										options={[
											{ id: 'daily', label: 'Daily' },
											{ id: 'reminder', label: 'Reminder' },
											{ id: 'task', label: 'Task' },
											{ id: 'item', label: 'List' },
										]}
									/>
								)}
								{c.kind === 'event' && withPrefix(c.title.trim(), startWith) !== c.title.trim() && (
									<span className={s.prefix}>{startWith}</span>
								)}
								<Input
									className={s.title}
									value={c.title}
									onChange={(e) => set(c.id, { title: e.target.value })}
									maxLength={c.kind === 'todo' || c.kind === 'task' ? 80 : 300}
									aria-label="Title"
								/>
								{c.kind === 'item' && (
									<label className={s.field}>
										<span>List</span>
										<Input
											list="capture-lists"
											value={c.list}
											onChange={(e) => set(c.id, { list: e.target.value })}
											maxLength={100}
										/>
										{!lists.some((l) => l.title.toLowerCase() === c.list.trim().toLowerCase()) && (
											<span className={s.new}>new list</span>
										)}
									</label>
								)}
								<div className={s.when}>
									{!(c.kind === 'todo' && c.type === 'daily') && (
										<DateInput
											className={s.date}
											value={c.day}
											aria-label="Day"
											onChange={(e) =>
												set(c.id, {
													day: e.target.value,
													endDay: c.endDay && c.endDay < e.target.value ? e.target.value : c.endDay,
												})
											}
										/>
									)}
									{c.kind !== 'task' && !(c.kind === 'todo' && c.type === 'task') && (
										<TimeInput
											className={s.time}
											value={c.time}
											aria-label={
												c.kind === 'event' ? 'Starts' : c.kind === 'todo' && c.type === 'daily' ? 'Alert' : 'Time'
											}
											onChange={(e) => set(c.id, { time: e.target.value })}
										/>
									)}
									{c.kind === 'event' && c.time && (
										<>
											<span aria-hidden="true">–</span>
											<TimeInput
												className={s.time}
												value={c.endTime}
												aria-label="Ends"
												onChange={(e) => set(c.id, { endTime: e.target.value })}
											/>
										</>
									)}
									{c.kind === 'event' && !c.time && <span className={s.note}>All day</span>}
									{c.kind === 'todo' && c.type === 'daily' && (
										<span className={s.note}>{c.time ? 'Alert' : 'No alert'}</span>
									)}
									{c.kind === 'todo' && c.type === 'task' && (
										<span className={s.note}>{c.day ? 'Due by' : 'No due date'}</span>
									)}
									{c.kind === 'item' && !c.day && <span className={s.note}>No day: just on the list</span>}
								</div>
								{c.kind === 'event' && c.time && (c.location || away) && (
									<ZonePick
										value={c.zone}
										onChange={(zone) => set(c.id, { zone })}
										start={c.day ? instantIn(c.day, c.time, c.zone) : undefined}
									/>
								)}
								{c.kind === 'todo' && c.type === 'daily' && (
									<>
										<div className={s.who} role="group" aria-label="Days">
											{LETTERS.map((label, d) => (
												<Chip
													key={d}
													pressed={c.days.includes(d)}
													onClick={() =>
														set(c.id, {
															days: c.days.includes(d) ? c.days.filter((x) => x !== d) : [...c.days, d].sort(),
														})
													}
												>
													{label}
												</Chip>
											))}
										</div>
										<div className={s.who} role="group" aria-label="Part of the day">
											{TIMES.map((t) => (
												<Chip key={t.label} pressed={c.part === t.id} onClick={() => set(c.id, { part: t.id })}>
													{t.label}
												</Chip>
											))}
										</div>
									</>
								)}
								{photo && flyerType(c) === 'task'
									? // A kid's or a grown-up's: who's picked decides which.
										whoPick(c, [...owners, ...kids], true, (who) =>
											set(
												c.id,
												flyerTask(
													who,
													kids.map((k) => k.id),
												),
											),
										)
									: c.kind === 'todo'
										? whoPick(c, c.type === 'daily' ? [...owners, ...kids] : owners, true)
										: c.kind === 'task'
											? whoPick(c, kids, true)
											: whoPick(c, members, c.kind === 'item')}
								{needs(c) && <p className={s.hint}>{needs(c)}</p>}
								{photo && c.kind !== 'event' && (c.notes.trim() || c.location) && (
									<p className={s.hint}>Its place, notes and photo are only kept with an event.</p>
								)}
								{c.kind === 'event' && (
									<TextArea
										className={s.notes}
										value={c.notes}
										onChange={(e) => set(c.id, { notes: e.target.value })}
										rows={Math.min(5, Math.max(2, c.notes.split('\n').length))}
										maxLength={4000}
										placeholder="Notes"
										aria-label="Notes"
									/>
								)}
							</li>
						))}
					</ul>
				)}
				<datalist id="capture-lists">
					{lists.map((l) => (
						<option key={l.id} value={l.title} />
					))}
				</datalist>

				{cards?.some((c) => c.kind === 'event') && <CalendarPick target={target} className={s.calendarPick} />}
				{cards && (
					<div className={sheet.actions}>
						{!photo && (
							<Button
								onClick={() => {
									setCards(null);
									setError(null);
								}}
							>
								Back
							</Button>
						)}
						<span className={sheet.spacer} />
						<Button onClick={onClose}>Cancel</Button>
						<Button
							variant="primary"

							// A card that still needs something holds it up (or is left out, with its ×), so nothing said is lost.
							disabled={!ready.length || ready.length < (cards?.length ?? 0) || adding}
							onClick={() => void addAll()}
						>
							{adding ? 'Adding…' : 'Add'}
						</Button>
					</div>
				)}
			</Sheet>
		</>
	);
}
