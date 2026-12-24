import { type CSSProperties, type ReactNode, useState } from 'react';
import { addDays, dayKey, fromDayKey, timeLabel, longDate } from '../../lib/dates';
import {
	useEventWeather,
	useMeals,
	usePlansAccess,
	useRangeEvents,
	useRecipes,
	useSpecialReminders,
	useTravelTimes,
	useWeather,
} from '../../lib/queries';
import { pickOfTheDay, useDailyThemes } from '../../lib/dailyThemes';
import { ENCOURAGEMENT_THEMES } from '../../lib/grownUpWords';
import { QUOTE_THEMES } from '../../lib/quotes';
import { timeLineFor } from '../../lib/timeQuotes';
import { sky } from '../../lib/weather';
import { eventPaint } from '../../lib/events';
import { useNow } from '../../lib/useNow';
import { LANDSCAPE_TABLET, EXTRAWIDE, useMediaQuery } from '../../lib/useMediaQuery';
import { firstName } from '../../lib/people';
import { askToOpen, mealAt, mealLabel, plannedOn, zone } from '../../lib/meals';
import type { CalEvent, Member, PlanMeal, Recipe } from '../../lib/types';
import type { Page } from '../nav/NavBar';
import { DayCalendar } from '../ui/DayCarousel';
import ForecastCard, { ForecastLoading } from './ForecastCard';
import FinishSetup from './FinishSetup';
import PhotoCard from '../photos/PhotoCard';
import KidsToday from './KidsToday';
import YourTasks from '../tasks/YourTasks';
import NeedsYou from './NeedsYou';
import ToPack from './ToPack';
import SpecialDays from './SpecialDays';
import { listDone } from '../calendar/EventChecklist';
import { useSeeEvents } from '../../lib/badges';
import { forecastBadge } from '../calendar/EventForecast';
import { Loading, Skeleton } from '../ui/Skeleton';
import ErrorBoundary from '../ui/ErrorBoundary';
import { problemText } from '../../lib/api';
import Problem, { loadProblem } from '../ui/Problem';
import ThemedHead from '../ui/ThemedHead';
import { tapArea } from '../../lib/haptics';
import s from './Today.module.css';
import { Card } from '../ui/Card';
import { TourSpot } from '../tour/Tour';

interface Props {
	today: string;
	members: Member[];
	/** The person this device is signed in as; null on the wall (the whole family's day). */
	me: string | null;
	/** Parent changes are allowed right now (Caught being good). */
	parent: boolean;
	onPage: (page: Page) => void;
	onOpenEvent: (event: CalEvent) => void;
	/** A grown-up adding a special day (a new event marked special); left out while the parent lock's on. */
	onAddSpecial?: () => void;
	/** A grown-up adding a task for someone (a member's id, or HOUSEHOLD); left out while the parent lock's on. */
	onAddTask?: (owner: string) => void;
	/** The photo slideshow's "Play screen saver". */
	onPlaySlideshow: () => void;
}

/** A recipe planned on a day, at its meal's usual time (ms). */
interface Meal {
	id: string;
	meal: PlanMeal;
	recipe: Recipe;
	at: number;
}

/** Be there this many minutes before it starts, for parking and walking in (as server/travel.ts plans). */
const ARRIVE_EARLY_MINUTES = 10;
/** The calendar's days: today, tomorrow and the rest of the week. */
const WEEK = 7;

/** "Good morning", "Good afternoon" or "Good evening". */
function greeting(now: Date) {
	const h = now.getHours();
	return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/**
 * Today (phones open on it): the family's calendar (today, tomorrow, the rest of the week), the
 * weather, special days coming up, how the kids are doing, what needs me, a quote and kind words for the
 * day, and the family's photo slideshow. On a tablet or a phone on its side, the cards in rows of two
 * (three on a big screen).
 */
export default function TodayPage({
	today,
	members,
	me,
	parent,
	onPage,
	onOpenEvent,
	onAddSpecial,
	onAddTask,
	onPlaySlideshow,
}: Props) {
	const now = useNow();
	const day = fromDayKey(today);
	const meMember = members.find((m) => m.id === me) ?? null;
	const weatherQuery = useWeather();
	const weather = weatherQuery.data;
	// The day's quote and kind words, from the themes this person keeps on.
	const quoteThemes = useDailyThemes(QUOTE_THEMES, 'quote', me).on;
	const kindThemes = useDailyThemes(ENCOURAGEMENT_THEMES, 'encouragement', me).on;

	// The week ahead: today, tomorrow and the five days after.
	const eventsQuery = useRangeEvents(day, WEEK);
	const events = eventsQuery.data ?? [];
	// The weather at the ones far from home (the server leaves out nearby ones).
	const away = useEventWeather(events.filter((e) => e.location && !e.busy).map((e) => e.id)).data ?? {};
	const ended = (e: CalEvent) => (e.allDay ? e.end <= today : Date.parse(e.end) <= now.getTime());
	const onDay = (e: CalEvent, d: string) => (e.allDay ? e.start <= d && e.end > d : dayKey(new Date(e.start)) === d);
	const sorted = [...events].sort((a, b) =>
		a.allDay === b.allDay ? a.start.localeCompare(b.start) : a.allDay ? -1 : 1,
	);
	const todays = sorted.filter((e) => onDay(e, today));
	const upNext = todays.filter((e) => !ended(e));
	const earlier = todays.filter(ended);
	const tomorrows = sorted.filter((e) => onDay(e, dayKey(addDays(day, 1))));
	// The recipes planned on a day (Cook today, or Plan ahead), each at its meal's usual time, among the
	// events; today's stay up next all day (Cook today at 8 PM still shows).
	const plans = useMeals().data;
	const recipes = useRecipes().data ?? [];
	const mealsOn = (d: string): Meal[] =>
		plannedOn(plans, d).flatMap((m) => {
			const r = recipes.find((x) => x.id === m.recipeId);
			return r ? [{ id: m.id, meal: m.meal, recipe: r, at: mealAt(d, m.meal, zone()) }] : [];
		});
	const mealsToday = mealsOn(today);
	const mealsTomorrow = mealsOn(dayKey(addDays(day, 1)));
	// The rest of the week, day by day (an all-day event over several days: once, on its first).
	const shown = new Set([...todays, ...tomorrows].map((e) => e.id));
	const restOfWeek = Array.from({ length: WEEK - 2 }, (_, i) => dayKey(addDays(day, i + 2)))
		.map((key) => {
			const on = sorted.filter((e) => onDay(e, key) && !shown.has(e.id));
			on.forEach((e) => shown.add(e.id));
			return { key, events: on, meals: mealsOn(key) };
		})
		.filter((d) => d.events.length > 0 || d.meals.length > 0);
	const drives = useTravelTimes(upNext.map((e) => e.id)).data ?? {};
	// Your reminders on each event (every repeat of it), to show a bell.
	const reminders = (useSpecialReminders(usePlansAccess().reminders).data ?? []).filter((r) => r.mine);

	const who = (e: CalEvent) => (e.memberIds.length === 0 ? [] : members.filter((m) => e.memberIds.includes(m.id)));
	const when = (e: CalEvent) =>
		e.allDay ? 'All day' : `${timeLabel(e.start)}${e.end ? ` – ${timeLabel(e.end)}` : ''}`;

	const eventRow = (e: CalEvent, showLeave: boolean) => {
		const people = who(e);
		const drive = drives[e.id];
		const leaveAt =
			showLeave && !e.allDay && drive ? new Date(Date.parse(e.start) - (drive + ARRIVE_EARLY_MINUTES) * 60_000) : null;
		const soon = leaveAt && leaveAt.getTime() - now.getTime() < 30 * 60_000;
		return (
			<li key={e.id}>
				<Seen id={e.id} />
				<button
					type="button"
					className={s.event}
					data-busy={e.busy || undefined}
					onClick={() => onOpenEvent(e)}
					// One color band per person on the left bar, as on the calendar; with several people
					// the border stays plain so the row isn't one person's.
					style={
						people.length === 0
							? ({ '--c': 'var(--line)' } as CSSProperties)
							: ({
									...eventPaint(e, members).vars,
									...(people.length > 1 && { '--edge': 'var(--line)' }),
								} as CSSProperties)
					}
				>
					<span className={s.when}>{when(e)}</span>
					<span className={s.what}>
						<span className={s.title}>{e.title}</span>
						{e.location && <span className={s.where}>{e.location}</span>}
						{people.length > 0 && <span className={s.where}>{people.map((p) => p.name).join(', ')}</span>}
						{/* Far from home: the weather there (opening the event shows more). */}
						{away[e.id] && forecastBadge(away[e.id]) && (
							<span className={s.leave}>{forecastBadge(away[e.id])} there</span>
						)}
						{/* What to bring: how much is packed (opening the event shows the list). */}
						{e.checklist.length > 0 && (
							<span className={`${s.leave} ${e.checklist.every((x) => x.done) ? s.packed : ''}`}>
								☑️ {listDone(e.checklist)}
							</span>
						)}
						{reminders.some((r) => r.key === e.planKey) && (
							<span className={s.leave}>
								🔔 {reminders.filter((r) => r.key === e.planKey).length === 1 ? 'Reminder' : 'Reminders'} set
							</span>
						)}
						{/* Under the event, so the title keeps the row's width on a phone. */}
						{leaveAt && (
							<span className={`${s.leave} ${soon ? s.leaveSoon : ''}`}>
								{leaveAt.getTime() <= now.getTime() ? 'Leave now' : `Leave by ${timeLabel(leaveAt)}`}
							</span>
						)}
					</span>
				</button>
			</li>
		);
	};

	// A planned meal: its meal where the time goes, the recipe's name; a tap opens the recipe.
	const mealRow = (m: Meal) => (
		<li key={m.id}>
			<button
				type="button"
				className={s.event}
				onClick={() => {
					askToOpen(m.recipe.id);
					onPage('recipes');
				}}
				style={{ '--c': 'var(--accent)' } as CSSProperties}
			>
				<span className={s.when}>{mealLabel(m.meal)}</span>
				<span className={s.what}>
					<span className={s.title}>🍽️ {m.recipe.title}</span>
				</span>
			</button>
		</li>
	);
	// Events and meals together, by time (all-day events first).
	const list = (items: CalEvent[], leave = false, meals: Meal[] = []) => (
		<ul className={s.events}>
			{[
				...items.map((e) => ({ at: e.allDay ? -Infinity : Date.parse(e.start), row: eventRow(e, leave) })),
				...meals.map((m) => ({ at: m.at, row: mealRow(m) })),
			]
				.sort((a, b) => a.at - b.at)
				.map((x) => x.row)}
		</ul>
	);
	const timeLine = timeLineFor(today);
	const calendar: { label: string; body: ReactNode }[] = [
		{
			label: 'Today',
			body: (
				<>
					{todays.length + mealsToday.length === 0 ? (
						<p className={s.none}>Nothing on the calendar today.</p>
					) : upNext.length + mealsToday.length === 0 ? (
						// The day's events are over: saying so, then a quote about time or a dad joke.
						<>
							<p className={s.none}>No more scheduled events today.</p>
							<blockquote className={s.quote}>
								<p>{timeLine.by ? `“${timeLine.text}”` : timeLine.text}</p>
								{timeLine.by && <footer>{timeLine.by}</footer>}
							</blockquote>
						</>
					) : (
						list(upNext, true, mealsToday)
					)}
					{earlier.length > 0 && (
						<details className={s.earlier}>
							<summary className={s.subHead}>Earlier today ({earlier.length})</summary>
							{list(earlier)}
						</details>
					)}
				</>
			),
		},
		{
			label: 'Tomorrow',
			body:
				tomorrows.length + mealsTomorrow.length === 0 ? (
					<p className={s.none}>Nothing on tomorrow.</p>
				) : (
					list(tomorrows, false, mealsTomorrow)
				),
		},
		{
			label: 'Rest of the week',
			body:
				restOfWeek.length === 0 ? (
					<p className={s.none}>Nothing else this week.</p>
				) : (
					restOfWeek.map((d) => (
						<div key={d.key} className={s.weekGroup}>
							<h3 className={s.subHead}>
								{fromDayKey(d.key).toLocaleDateString([], {
									weekday: 'long',
									month: 'short',
									day: 'numeric',
								})}
							</h3>
							{list(d.events, false, d.meals)}
						</div>
					))
				),
		},
	];
	const look = weather && sky(weather.code, weather.isDay);
	const quote = pickOfTheDay(quoteThemes, today);
	const kind = pickOfTheDay(kindThemes, today);
	// A tablet on its side, or anything bigger: the calendar in a column of its own on the right.
	const twoColumns = useMediaQuery(LANDSCAPE_TABLET);
	const threeColumns = useMediaQuery(EXTRAWIDE);
	// The cards scrolled down: on phones the header slims to the date, time and weather, with a shadow
	// over the cards (Today.module.css's .scrolled).
	const [scrolled, setScrolled] = useState(false);

	// The cards. A tablet on its side and anything bigger: two columns, the calendar on the right (today,
	// then tomorrow and the rest of the week under it) with the special days under it, the rest down the
	// left. Otherwise one list.
	const calendarCard = (
		<TourSpot id="today-calendar">
			<Card aria-label="Calendar">
				{/* Loading: a few event-shaped rows, so the calendar isn't "nothing today" before it knows. */}
				{eventsQuery.isError ? (
					<Problem
						message={loadProblem('the calendar', eventsQuery.error)}
						onRetry={() => void eventsQuery.refetch()}
					/>
				) : eventsQuery.isPending ? (
					<Loading label="Loading the calendar">
						<Skeleton width="60%" height="2.4rem" round />
						<Skeleton height="3.6rem" />
						<Skeleton height="3.6rem" />
						<Skeleton height="3.6rem" />
					</Loading>
				) : (
					<DayCalendar days={calendar} styles={s} stacked={twoColumns || threeColumns} three={false} bar />
				)}
			</Card>
		</TourSpot>
	);
	const weatherCard = weatherQuery.isError ? (
		<Card title="Weather">
			<Problem
				message={problemText(weatherQuery.error, "Couldn't load the weather.")}
				onRetry={() => void weatherQuery.refetch()}
			/>
		</Card>
	) : weather ? (
		<ForecastCard weather={weather} />
	) : weatherQuery.isPending ? (
		<ForecastLoading />
	) : null;
	const specialCard = <SpecialDays today={today} onAdd={onAddSpecial} />;
	const kidsCard = (
		<TourSpot id="today-kids">
			<KidsToday today={today} members={members} parent={parent} onPage={onPage} />
		</TourSpot>
	);
	// Yours and the household's are for grown-ups: not on a locked screen.
	const tasksCard = onAddTask ? (
		<TourSpot id="today-tasks">
			<YourTasks today={today} members={members} onTasks={() => onPage('tasks')} onAdd={onAddTask} />
		</TourSpot>
	) : null;
	const packCard = <ToPack today={today} now={now} onOpenEvent={onOpenEvent} />;
	const needsCard = <NeedsYou me={me} onPage={onPage} />;
	const quoteCard = (
		<Card aria-label="Quote of the day">
			<ThemedHead themes={quoteThemes} of={QUOTE_THEMES.length}>
				<h2 className={s.cardHead}>
					Quote of the day <span className={s.cardHeadSubtext}>({quote.theme.name})</span>
				</h2>
			</ThemedHead>
			<blockquote className={s.quote}>
				<p>“{quote.item.text}”</p>
				<footer>{quote.item.by}</footer>
			</blockquote>
		</Card>
	);
	const encouragementCard = (
		<Card aria-label="Encouragement">
			<ThemedHead themes={kindThemes} of={ENCOURAGEMENT_THEMES.length}>
				<h2 className={s.cardHead}>
					Encouragement <span className={s.cardHeadSubtext}>({kind.theme.name})</span>
				</h2>
			</ThemedHead>
			<p className={s.kindWords}>
				<span className={s.kindPicture} aria-hidden="true">
					{kind.item.picture}
				</span>
				{kind.item.text}
			</p>
		</Card>
	);
	// The family's slideshow (the screen saver's photos), as on the calendar.
	const photosCard = <PhotoCard onPlay={onPlaySlideshow} className={s.slideshow} />;

	// Each card to itself: one that breaks says so, and the rest of Today carries on.
	const guard = (what: string, card: ReactNode) => <ErrorBoundary what={what}>{card}</ErrorBoundary>;

	return (
		<section className={s.page} aria-label="Today" {...tapArea}>
			<header className={`${s.head} ${scrolled ? s.scrolled : ''}`}>
				{/* The tour lights the words and the weather: the header itself runs edge to edge. */}
				<TourSpot id="today-head">
					<div className={s.headText}>
						<h1 className={s.hello}>
							{greeting(now)}
							{meMember ? `, ${firstName(meMember.name)}` : ''}
						</h1>
						<div className={s.date}>
							<span className={`${s.nowrap} ${s.time}`}>{timeLabel(now)}</span> · {longDate(now)}
						</div>
					</div>
					{weatherQuery.isPending && (
						<Loading label="Loading the weather" className={s.headWeather}>
							<Skeleton width="4.5rem" height="2.2rem" />
						</Loading>
					)}
					{weather && look && (
						<div className={s.headWeather} aria-label={`${weather.temp}°, feels like ${weather.feels}°, ${look.label}`}>
							<span className={s.headIcon} aria-hidden="true">
								{look.icon}
							</span>
							<span className={s.headTemp}>{weather.temp}°</span>
							<span className={s.headFeels}>Feels {weather.feels}°</span>
						</div>
					)}
				</TourSpot>
			</header>

			<div className={s.scroll} onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 8)}>
				{threeColumns ? (
					<div className={s.threeColumns}>
						<div className={s.column}>
							{guard('finishing setting up', <FinishSetup />)}
							{guard('what to pack', packCard)}
							{guard('the calendar', calendarCard)}
							{guard('the quote', quoteCard)}
							{guard('the encouragement', encouragementCard)}
						</div>
						<div className={s.column}>
							{guard('your tasks', tasksCard)}
							{guard("the kids' day", kidsCard)}
							{guard('List items', needsCard)}
							{guard('special days', specialCard)}
						</div>
						<div className={s.column}>
							{guard('the photos', photosCard)}
							{guard('the weather', weatherCard)}
						</div>
					</div>
				) : twoColumns ? (
					<div className={s.columns}>
						<div className={s.column}>
							{guard('finishing setting up', <FinishSetup />)}
							{guard('what to pack', packCard)}
							{guard('the calendar', calendarCard)}
							{guard('your tasks', tasksCard)}
							{guard("the kids' day", kidsCard)}
							{guard('special days', specialCard)}
						</div>
						<div className={s.column}>
							{guard('the quote', quoteCard)}
							{guard('the encouragement', encouragementCard)}
							{guard('List items', needsCard)}
							{guard('the photos', photosCard)}
							{guard('the weather', weatherCard)}
						</div>
					</div>
				) : (
					<div className={s.cards}>
						{guard('finishing setting up', <FinishSetup />)}
						{guard('what to pack', packCard)}
						{guard('the calendar', calendarCard)}
						{guard('your tasks', tasksCard)}
						{/* The smaller cards in columns that each stack on their own (no gaps under a short card). */}
						<div className={s.flow}>
							<div className={s.column}>
								{guard("the kids' day", kidsCard)}
								{guard('List items', needsCard)}
								{guard('special days', specialCard)}
							</div>
							<div className={s.column}>
								{guard('the quote', quoteCard)}
								{guard('the encouragement', encouragementCard)}
								{guard('the photos', photosCard)}
								{guard('the weather', weatherCard)}
							</div>
						</div>
					</div>
				)}
			</div>
		</section>
	);
}

/** An event on screen here (the day shown, not one behind Tomorrow) is seen: its alert's badge goes (lib/badges.ts). */
function Seen({ id }: { id: string }) {
	useSeeEvents([id]);
	return null;
}
