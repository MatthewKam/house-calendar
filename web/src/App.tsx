import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { pageOf, useStartPage } from './lib/startPage';
import { dayKey, fromDayKey, startOfWeek } from './lib/dates';
import { useCalendarView } from './lib/useCalendarView';
import { useToday } from './lib/useToday';
import type { CalEvent, Task, TaskInput, EventInput, Scope } from './lib/types';
import {
	useTaskLists,
	useTasks,
	useTasksDone,
	useDeleteTask,
	useDeleteEvent,
	useRestoreEvent,
	useSaveTask,
	useMembers,
	useSaveEvent,
	useSettings,
	useSyncStatus,
	useAuthStatus,
	useLiveEvents,
	keys,
	useRangeEvents,
	useLists,
	useMeals,
	useRecipes,
	useWeather,
} from './lib/queries';
import { useWidgetToday, widgetToday } from './lib/widgetToday';
import EventDialog from './components/calendar/EventDialog';
import CalendarPage from './components/calendar/CalendarPage';
import { EVERYONE } from './components/calendar/PeopleFilter';
import TasksPage from './components/tasks/TasksPage';
import TodayPage from './components/today/TodayPage';
import NavBar, { type Page } from './components/nav/NavBar';
import LeaveAlerts from './components/calendar/LeaveAlerts';
import Fab from './components/nav/Fab';
import { useSendPurchases } from './lib/usePurchases';
import { usePage } from './lib/usePage';
import { BackButton } from './components/ui/BackButton';
import { useEdgeSwipe } from './lib/useEdgeSwipe';
// Android's Back goes back through the same steps (only there).
import './lib/androidBack';
import ListView, { AddToListSheet } from './components/lists/ListView';
import QuickAdd, { type QuickAction } from './components/nav/QuickAdd';
import RewardDialog from './components/rewards/RewardDialog';
import MomentDialog from './components/tasks/MomentDialog';
import CaptureSheet from './components/capture/CaptureSheet';
import SnapSheet from './components/capture/SnapSheet';
import RewardsPage from './components/rewards/RewardsPage';
import { useScreenSaver } from './lib/useScreenSaver';
import { useWakeLock } from './lib/useWakeLock';
import { useAutoLock, useParent } from './lib/useParent';
import ParentUnlock from './components/account/ParentUnlock';
import KidModeStart from './components/kid/KidModeStart';
import GrownUpPin from './components/account/GrownUpPin';
import { useKidMode } from './lib/useKidMode';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from './lib/api';
import { SAY_AGAIN, hotStep, useHotAction, type HotAction } from './lib/useHotAction';
import { takePicture } from './lib/native';
import { useCheer } from './lib/useCheer';
import TaskDialog from './components/tasks/TaskDialog';
import { PAGE_ACTION } from './lib/quickMenu';
import { taskProgress } from './lib/tasks';
import Celebration from './components/ui/Celebration';
import Toast, { type ToastMessage } from './components/ui/Toast';
import Floats from './components/ui/Floats';
import OfflineBar from './components/ui/OfflineBar';
import { PHONE, PHONE_SIDEWAYS, SHORT_DESKTOP, useMediaQuery } from './lib/useMediaQuery';
import { useFlyerDrop } from './lib/useFlyerDrop';
import ErrorBoundary from './components/ui/ErrorBoundary';
import { lazyPage } from './lib/lazyPage';
import s from './App.module.css';
import PasskeyOffer from './components/account/PasskeyOffer';
import Tour from './components/tour/Tour';
import { TOUR_STOPS } from './lib/tour';

// Loaded when first opened, so a phone opening the calendar doesn't download them: kid mode (with
// Learn's games), Photos, the screen saver and Settings. Each is shown inside <Suspense fallback={null}>.
const KidMode = lazyPage(() => import('./components/kid/KidMode'));
const PhotosPage = lazyPage(() => import('./components/photos/PhotosPage'));
const RecipesPage = lazyPage(() => import('./components/recipes/RecipesPage'));
const ScreenSaver = lazyPage(() => import('./components/photos/ScreenSaver'));
const Settings = lazyPage(() => import('./components/settings/Settings'));
import { isKid } from './lib/people';
import { useBadges, useSeeEvents } from './lib/badges';
import { useCountOpened } from './lib/opened';
import { useTheme } from './lib/useTheme';
import { useAccent } from './lib/accent';
import { useTexture } from './lib/texture';
import { useUiScale } from './lib/useUiScale';

/** The one sheet or dialog open over the app (one at a time: opening another closes it). */
type Open =
	/** An event: a new one on `day`, or `event`. special: a new special day, from Today. */
	| { kind: 'event'; day: string; event?: CalEvent; special?: boolean }
	/** A task: one to edit, or someone to start a new one for (a kid's as a goal). blank: from the round +, no one picked yet. */
	| { kind: 'task'; blank?: boolean; task?: Task; memberId?: string; goal?: boolean }
	/** A guardian's PIN, then `then` (e.g. opening Settings). */
	| { kind: 'unlock'; then?: () => void }
	| { kind: 'kidModeStart' }
	| { kind: 'kidModeLeave' }
	/** The phone's +: Add to a list, Caught being good. */
	| { kind: 'list' }
	| { kind: 'good' }
	/** Add a reward (a new jar), from the +. */
	| { kind: 'jar' }
	/** Snap it: its photos, for picking what they are. */
	| { kind: 'snap'; photos: File[] }
	/** Say it, or a flyer (with its photo; `snapped`: from Snap it, which it can go back to). */
	| { kind: 'capture'; photo?: File; snapped?: boolean; listenNow?: boolean };

/** Each page, as a message names it ("Something went wrong with Tasks"). */
const PAGE_NAMES: Record<Page, string> = {
	today: 'Today',
	calendar: 'the calendar',
	tasks: 'Tasks',
	lists: 'Lists',
	rewards: 'Rewards',
	photos: 'Photos',
	recipes: 'Recipes',
	settings: 'Settings',
};

export default function App() {
	const today = useToday();
	// The calendar's name filters (member ids, or EVERYONE): Tasks follows a single one.
	const [focus, setFocus] = useState<string[]>([]);
	const [open, setOpen] = useState<Open | null>(null);
	const close = () => setOpen(null);
	const dialog = open?.kind === 'event' ? open : null;
	const taskDialog = open?.kind === 'task' ? open : null;
	// Which page fills the main area. Kept in the address (#tasks), so a refresh stays on it.
	// The nav bar goes to a page (go); links on a page follow, and the page they open shows Back.
	const { page, go, follow, from, back } = usePage();
	// On the Home Screen, a swipe from the left edge goes back too (the iPhone app and Safari have their own).
	const shell = useRef<HTMLDivElement>(null);
	useEdgeSwipe(shell, back);
	const [toast, setToast] = useState<ToastMessage | null>(null);

	const closeToast = useCallback(() => setToast(null), []);

	const members = useMembers().data ?? [];
	const settings = useSettings();
	// This device's text size (Settings, Look and feel).
	const [uiScale] = useUiScale();
	const saveEvent = useSaveEvent();
	const saveTask = useSaveTask();
	const deleteTask = useDeleteTask();
	// Today's task progress per person, shown as a fill behind each name in the calendar's filters.
	const tasks = useTasks().data ?? [];
	const tasksDone = useTasksDone(startOfWeek(fromDayKey(today))).data ?? [];
	// A grown-up with no task list has none to do (a task for everyone isn't theirs).
	const lists = useTaskLists().data ?? [];
	const progress = taskProgress(
		tasks,
		tasksDone,
		today,
		members.filter((m) => isKid(m) || lists.includes(m.id)),
	);
	const deleteEvent = useDeleteEvent();

	// Confetti and a big Hooray when a kid ticks the last of today's required tasks, or fills a reward jar.
	const cheer = useCheer(members, today);
	const restoreEvent = useRestoreEvent();

	// The month or week on screen, the day open in the panel, and moving between them.
	const calendar = useCalendarView(today);
	const { newEventDay } = calendar;
	// The phone's bar (and its +): along the bottom, or down the left with the phone on its side or in a
	// short computer window.
	const phone = useMediaQuery(PHONE);
	// Where leaving Settings goes (after starting kid mode or wall mode, say): the page the app opens on
	// (this device's pick, lib/startPage.ts).
	const home: Page = pageOf(useStartPage()[0]);
	const shortDesktop = useMediaQuery(SHORT_DESKTOP);
	const phoneBar = useMediaQuery(PHONE_SIDEWAYS) || shortDesktop || phone;
	// A removed person can't stay picked.
	const stale = members.length > 0 ? focus.filter((f) => f !== EVERYONE && !members.some((m) => m.id === f)) : [];
	if (stale.length) setFocus(focus.filter((f) => !stale.includes(f)));
	const sync = useSyncStatus().data;

	// Photos when the wall is idle.
	const saver = useScreenSaver();
	// The parent lock: what kids can't change. It locks itself again when idle or the screen saver starts.
	const parentLock = useParent();
	useAutoLock(saver.on);
	// Who's signed in here, shown at the bottom of the bar.
	const auth = useAuthStatus().data;
	const signedIn = auth?.signedIn ? auth : null;
	// Events on screen update within seconds of a change (a Google calendar, another device), not each minute.
	useLiveEvents(!!signedIn);
	// What was bought on this iPhone (Premium), sent to the server: a guardian's own only.
	useSendPurchases(signedIn?.kind === 'user' && signedIn.role === 'guardian' && !signedIn.demo);
	// Settings is for grown-ups: on it with the device locked (it locked itself, or a refresh on
	// #settings), off to the first page.
	const settingsLocked = page === 'settings' && !!auth && !parentLock.parent;
	useEffect(() => {
		if (settingsLocked) go(home);
	}, [settingsLocked, go, home]);
	// Kid mode: turned on for this device by a parent, or a kid's own device (added by code) while it's locked.
	const [kidModeFor, setKidMode] = useKidMode();
	const kids = members.filter(isKid);
	// Photos the phone's + picked, on their way to the Photos page.
	const [pickedPhotos, setPickedPhotos] = useState<File[] | null>(null);
	// Add a recipe from the phone's +, for the Recipes page to open.
	const [addingRecipe, setAddingRecipe] = useState(false);
	// A recipe's pictures from Snap it, on their way to the Recipes page.
	const [snappedRecipe, setSnappedRecipe] = useState<File[] | null>(null);
	// Say it, or Snap it: on when the server has Claude.
	const capture = useQuery({ queryKey: ['capture'], queryFn: api.captureOn, staleTime: Infinity });
	const captureOn = capture.data?.on ?? false;
	const kidDevice =
		signedIn?.kind === 'device' && signedIn.role === 'kid' && !parentLock.parent ? signedIn.memberId : null;
	// A flyer's photo dragged onto the page is read straight away (on Photos, a drop adds to the album).
	const takeFlyer = useCallback((photo: File) => setOpen({ kind: 'capture', photo }), []);
	const notAPhoto = useCallback(() => setToast({ text: 'Drop a photo of the flyer (a JPEG, PNG or HEIC)' }), []);
	const draggingFlyer = useFlyerDrop(
		// Not on Photos or Recipes: they take dropped pictures themselves.
		parentLock.parent &&
			captureOn &&
			!kidModeFor &&
			!kidDevice &&
			page !== 'photos' &&
			page !== 'recipes' &&
			open?.kind !== 'capture' &&
			open?.kind !== 'snap',
		takeFlyer,
		notAPhoto,
	);
	// Kid mode turned on here: every kid, to switch between, starting with the one picked. A kid's own
	// device: just them.
	const kidView = kidModeFor ? kids : kidDevice ? members.filter((m) => m.id === kidDevice) : null;
	// The tour (components/tour): a grown-up's first visit (after the setup steps, which AuthGate shows
	// first), and again from Settings. It goes page to page by itself, and ends back where it started.
	const qc = useQueryClient();
	// From Settings it opens on its contents, to start at the beginning or jump to a part.
	const [tour, setTour] = useState<{ from: Page; contents?: boolean } | null>(null);
	const startTour = useCallback(() => {
		setOpen(null);
		setTour({ from: page, contents: true });
	}, [page]);
	// Reminders waiting for a grown-up (lib/badges.ts): on the tabs and the app icon. Kids and the wall have none.
	const badges = useBadges(signedIn?.kind === 'user' && signedIn.role === 'guardian' && !kidView);
	// Pages opened, counted for the admin page (not the tour's own page turns, or kid view).
	useCountOpened(signedIn?.household && !kidView && !tour ? page : null);
	// An event opened is seen: its alert's badge goes.
	useSeeEvents(dialog?.event ? [dialog.event.id] : []);
	const firstVisit =
		signedIn?.kind === 'user' && signedIn.role === 'guardian' && signedIn.tourSeen === false && !kidView;
	const tourOffered = useRef(false);
	useEffect(() => {
		// Once the family has loaded, so the pages have something to point at.
		if (!firstVisit || tourOffered.current || members.length === 0) return;
		tourOffered.current = true;
		setOpen(null);
		setTour({ from: home });
	}, [firstVisit, members.length, home]);
	function endTour() {
		if (!tour) return;
		go(tour.from);
		setTour(null);
		// Seen (finished or skipped): not again on this person's other devices.
		if (signedIn && signedIn.tourSeen === false) {
			qc.setQueryData(keys.auth, { ...signedIn, tourSeen: true });
			api.tourSeen(true).catch(() => {});
		}
	}
	// The Home Screen's Today widget (iPhone app): today's and tomorrow's events, as the Today page has them
	// (the same week's events, so nothing more is loaded).
	const widgetEvents = useRangeEvents(fromDayKey(today), 7).data;
	const widgetPlans = useMeals().data;
	const widgetRecipes = useRecipes().data;
	const widgetLists = useLists().data;
	const widgetWeather = useWeather().data;
	useWidgetToday(
		widgetEvents
			? widgetToday(
					{
						events: widgetEvents,
						members,
						plans: widgetPlans,
						recipes: widgetRecipes,
						lists: widgetLists,
						tasks,
						done: tasksDone,
						weather: widgetWeather,
					},
					fromDayKey(today),
				)
			: undefined,
	);
	// Light or dark, as picked in Settings (or the device's own); kid mode stays light.
	useTheme(!!kidView);
	// The wall wears the household's accent (the account holder's pick); everything else its own.
	useAccent(signedIn?.role === 'wall' && settings.data ? (settings.data.accent ?? null) : undefined);
	// And its texture, the same way.
	useTexture(!!kidView, signedIn?.role === 'wall' && settings.data ? (settings.data.texture ?? null) : undefined);
	// Leaving: a kid's own device unlocks for a parent (and comes back when it locks again); anywhere
	// else a guardian's PIN turns it off. Never just a tap, even when every PIN has gone since it started
	// (cleared, or its guardian's account deleted): then it waits for a guardian to set one. Only a home
	// server without accounts has no PINs to ask for.
	function leaveKidMode() {
		if (!kidModeFor) setOpen({ kind: 'unlock' });
		else if (signedIn) setOpen({ kind: 'kidModeLeave' });
		else setKidMode(null);
	}
	// The wall and kid mode keep the screen on, and so does the screen saver (it takes over instead of the
	// device sleeping; on a phone only while it's playing), unless the battery is low.
	useWakeLock(signedIn?.role === 'wall' || !!kidView || saver.on || saver.ready);
	// Back from connecting Google Calendar (…/?calendar=connected, or what went wrong).
	useEffect(() => {
		const url = new URL(window.location.href);
		const result = url.searchParams.get('calendar');
		if (!result) return;
		url.searchParams.delete('calendar');
		history.replaceState(null, '', url.pathname + url.search + url.hash);
		setToast({
			text:
				result === 'connected'
					? 'Google Calendar connected. Its events will show in a moment.'
					: `Google Calendar: ${result}`,
		});
	}, []);

	// Picked by pressing and holding Sprig's icon (the iPhone app).
	const [hot, hotDone] = useHotAction();
	function runHot(action: HotAction) {
		if (action === 'say') setOpen({ kind: 'capture', listenNow: true });
		else if (action === 'task') setOpen({ kind: 'task', blank: true });
		else if (action === 'list') setOpen({ kind: 'list' });
		else if (action === 'event') setOpen({ kind: 'event', day: today });
		else if (action === 'recipe') {
			setAddingRecipe(true);
			follow('recipes');
		} else
			takePicture().then(
				(photo) => photo && setOpen({ kind: 'snap', photos: [photo] }),
				(e: { code?: string }) =>
					setToast({
						text:
							e.code === 'denied'
								? "Sprig can't use the camera. Turn it on in the iPhone's Settings, under Sprig."
								: "The camera can't open right now.",
					}),
			);
	}
	// Runs after each render while one waits, as any of what it waits for may be what changed.
	// eslint-disable-next-line react-hooks/exhaustive-deps
	useEffect(() => {
		if (!hot) return;
		const step = hotStep(hot, {
			ready: !!auth && members.length > 0,
			kid: !!kidView,
			parent: parentLock.parent,
			captureOn:
				capture.data?.on ??
				(capture.isError || capture.fetchStatus === 'paused' ? ('offline' as const) : ('loading' as const)),
			busy: !!open && open.kind !== 'unlock',
			same:
				(hot === 'say' && open?.kind === 'capture' && !open.photo) ||
				(hot === 'task' && open?.kind === 'task' && !!open.blank) ||
				(hot === 'list' && open?.kind === 'list') ||
				(hot === 'event' && open?.kind === 'event' && !open.event),
		});
		if (step.do === 'wait') return;
		hotDone();
		if (step.do === 'drop') return;
		saver.hide();
		if (step.do === 'again') {
			if (hot === 'say') window.dispatchEvent(new Event(SAY_AGAIN));
		} else if (step.do === 'say') setToast({ text: step.text });
		else if (step.do === 'unlock') setOpen({ kind: 'unlock', then: () => runHot(hot) });
		else runHot(hot);
	});

	// Any edit that couldn't be saved (it was shown straight away, and has been put back).
	useEffect(() => {
		const failed = (e: Event) => setToast({ text: `Couldn't save: ${(e as CustomEvent<string>).detail}` });
		window.addEventListener('household:save-failed', failed);
		return () => window.removeEventListener('household:save-failed', failed);
	}, []);

	useEffect(() => {
		document.documentElement.style.fontSize = `${18 * uiScale}px`;
	}, [uiScale]);

	/** Opens an event, unless it's someone else's Busy time (nothing to show). */
	function openEvent(event: CalEvent, day: string) {
		if (!event.busy) setOpen({ kind: 'event', day, event });
	}

	function save(input: EventInput) {
		const id = dialog?.event?.id;
		close();
		saveEvent.mutate(
			{ id, input },
			{
				// A new event can be taken back: Undo deletes it (from iCloud or Google too, straight away).
				onSuccess: (added) => {
					if (id || !added) return;
					setToast({
						text: `Added “${added.title}”`,
						undo: () => deleteEvent.mutate({ id: added.id, scope: added.repeats ? 'all' : 'one', undo: true }),
					});
				},
			},
		);
	}

	function saveTaskInput(input: TaskInput) {
		const id = taskDialog?.task?.id;
		close();
		saveTask.mutate({ id, input });
	}

	function removeTask(task: Task) {
		close();
		deleteTask.mutate(task.id);
	}

	function remove(ev: CalEvent, scope: Scope = 'one') {
		close();
		const synced = ev.calendarId !== 'local';
		deleteEvent.mutate(
			{ id: ev.id, scope },
			{
				onSuccess: () =>
					setToast({
						text: `Deleted “${ev.title}”${ev.repeats ? (scope === 'all' ? ' (every day)' : ' (this day)') : ''}`,
						// iCloud events wait before the delete is sent, and repeating ones are kept a while, so Undo just cancels it.
						undo: () =>
							synced || ev.repeats
								? restoreEvent.mutate(ev.id)
								: saveEvent.mutate({
										input: {
											title: ev.title,
											memberIds: ev.memberIds,
											location: ev.location,
											allDay: ev.allDay,
											start: ev.start,
											end: ev.end,
											...(ev.timeZone ? { timeZone: ev.timeZone } : {}),
										},
									}),
					}),
			},
		);
	}

	if (kidView) {
		return (
			<>
				{/* Wait for the family, so it doesn't flash "No kids yet". */}
				{members.length > 0 && (
					<ErrorBoundary what="kid mode" kind="kid" onLeave={leaveKidMode}>
						<Suspense fallback={null}>
							<KidMode
								today={today}
								kids={kidView}
								members={members}
								onLeave={leaveKidMode}
								startWith={kidModeFor ?? undefined}
								askPin={!!signedIn && signedIn.guardianPins > 0}
								ownDevice={!!kidDevice}
							/>
						</Suspense>
					</ErrorBoundary>
				)}
				{open?.kind === 'kidModeLeave' && (
					<GrownUpPin
						title="Leave kid mode"
						body={
							signedIn && signedIn.guardianPins === 0
								? 'No guardian has a PIN now. Set one on your own phone (Settings → Users), then type it here.'
								: "Type a guardian's PIN to go back to the whole app."
						}
						okLabel="Leave"
						onClose={close}
						onOk={() => {
							close();
							setKidMode(null);
						}}
					/>
				)}
				{open?.kind === 'unlock' && <ParentUnlock onClose={close} onDone={open.then} />}
				{saver.on && (
					<Suspense fallback={null}>
						<ScreenSaver
							photos={saver.photos}
							settings={saver.settings}
							onClose={saver.hide}
							onOpenEvent={saver.hide}
						/>
					</Suspense>
				)}
				{cheer.cheer && <Celebration cheer={cheer.cheer} onDone={cheer.done} />}
				<Floats kid>{toast && <Toast message={toast} onDone={closeToast} />}</Floats>
			</>
		);
	}

	// The phone's + (and Today's, on anything bigger), top of the stack first (a page with its own action opens a shorter one: quickMenu). Adding events, tasks and moments needs a parent; anyone
	// adds to a list or a photo.
	const quickActions: QuickAction[] = [
		...(parentLock.parent
			? [
					{
						kind: 'event' as const,
						onPick: () => setOpen({ kind: 'event', day: page === 'calendar' ? newEventDay() : today }),
					},
				]
			: []),
		{ kind: 'list', onPick: () => setOpen({ kind: 'list' }) },
		...(parentLock.parent && kids.length ? [{ kind: 'good' as const, onPick: () => setOpen({ kind: 'good' }) }] : []),
		...(parentLock.parent && kids.length ? [{ kind: 'jar' as const, onPick: () => setOpen({ kind: 'jar' }) }] : []),
		...(parentLock.parent ? [{ kind: 'task' as const, onPick: () => setOpen({ kind: 'task', blank: true }) }] : []),
		// From pictures (the camera or the phone's photos) or a link: the Recipes page's own Add a recipe.
		...(parentLock.parent
			? [
					{
						kind: 'recipe' as const,
						onPick: () => {
							setAddingRecipe(true);
							follow('recipes');
						},
					},
				]
			: []),
		{
			kind: 'photo',
			files: (files) => {
				setPickedPhotos(files);
				follow('photos');
			},
		},
		// Nearest the thumb.
		...(parentLock.parent && captureOn
			? [
					{ kind: 'snap' as const, files: (files: File[]) => setOpen({ kind: 'snap', photos: [files[0]] }) },
					{ kind: 'say' as const, onPick: () => setOpen({ kind: 'capture' }) },
				]
			: []),
	];

	return (
		<>
			<div className={s.app}>
				<NavBar
					phone={phoneBar}
					center={<QuickAdd actions={quickActions} first={PAGE_ACTION[page]} />}
					capture={
						parentLock.parent && captureOn
							? {
									onSay: () => setOpen({ kind: 'capture' }),
									onSnap: (photo) => setOpen({ kind: 'snap', photos: [photo] }),
								}
							: undefined
					}
					page={page}
					onPage={go}
					badges={badges}
					// Settings is for parents: unlock first if locked.
					onSettings={() =>
						parentLock.parent ? go('settings') : setOpen({ kind: 'unlock', then: () => go('settings') })
					}
					lock={
						parentLock.lockable
							? {
									parent: parentLock.parent,
									by: signedIn?.unlockedBy ?? null,
									onTap: () => (parentLock.parent ? parentLock.lock.mutate() : setOpen({ kind: 'unlock' })),
								}
							: undefined
					}
				/>
				<div className={s.shell} ref={shell}>
					{from && <BackButton to={from} onBack={back} />}
					<ErrorBoundary what={PAGE_NAMES[page]} kind="page" resetKey={page}>
						{page === 'today' ? (
							<TodayPage
								today={today}
								members={members}
								me={signedIn?.memberId ?? null}
								parent={parentLock.parent}
								onPage={follow}
								onOpenEvent={(event) => openEvent(event, event.allDay ? event.start : dayKey(new Date(event.start)))}
								onAddSpecial={
									parentLock.parent ? () => setOpen({ kind: 'event', day: today, special: true }) : undefined
								}
								onAddTask={parentLock.parent ? (memberId) => setOpen({ kind: 'task', memberId }) : undefined}
								onPlaySlideshow={saver.show}
							/>
						) : page === 'tasks' ? (
							<TasksPage
								today={today}
								members={members}
								focus={focus.length === 1 ? focus[0] : null}
								locked={!parentLock.parent}
								onAdd={(memberId) => setOpen({ kind: 'task', memberId })}
								onEdit={(task) => setOpen({ kind: 'task', task })}
							/>
						) : page === 'lists' ? (
							<ListView plusInBar={phoneBar} />
						) : page === 'rewards' ? (
							<RewardsPage today={today} members={members} plusInBar={phoneBar} />
						) : page === 'settings' ? (
							// For grown-ups only: locked (or it locks itself while open), the app's first page instead.
							parentLock.parent && (
								<Suspense fallback={null}>
									<Settings
										members={members}
										// Kid mode starts from Settings (Screen); a kid's own device is in it already.
										onKidMode={
											kids.length && signedIn?.role !== 'kid' ? () => setOpen({ kind: 'kidModeStart' }) : undefined
										}
										onLeave={() => go(home)}
										onTour={startTour}
									/>
								</Suspense>
							)
						) : page === 'recipes' ? (
							<Suspense fallback={null}>
								<RecipesPage
									parent={parentLock.parent}
									plusInBar={phoneBar}
									addNow={addingRecipe}
									onAdding={() => setAddingRecipe(false)}
									snapped={snappedRecipe}
									onSnapped={() => setSnappedRecipe(null)}
									onSnapBack={(photos) => setOpen({ kind: 'snap', photos })}
								/>
							</Suspense>
						) : page === 'photos' ? (
							<Suspense fallback={null}>
								<PhotosPage
									onPreview={saver.show}
									incoming={pickedPhotos}
									onTaken={() => setPickedPhotos(null)}
									plusInBar={phoneBar}
								/>
							</Suspense>
						) : (
							<CalendarPage
								today={today}
								members={members}
								tasks={tasks}
								progress={progress}
								focus={focus}
								onFocus={setFocus}
								calendar={calendar}
								onAdd={parentLock.parent ? (day) => setOpen({ kind: 'event', day }) : undefined}
								onOpen={openEvent}
							/>
						)}
					</ErrorBoundary>
				</div>
			</div>

			{/* Pop-ups: one that breaks says so, with Close, and the page under it carries on. */}
			<ErrorBoundary
				what="this window"
				className={s.popupProblem}
				resetKey={open ?? dialog ?? taskDialog}
				retryLabel="Close"
				onRetry={close}
			>
				{dialog && (
					<EventDialog
						key={dialog.event?.id ?? `${dialog.day}${dialog.special ? '-special' : ''}`}
						day={dialog.day}
						event={dialog.event}
						special={dialog.special}
						members={members}
						onSave={save}
						onDelete={remove}
						onClose={close}
						canEditSynced={!!sync?.canWrite}
						locked={!parentLock.parent}
					/>
				)}

				{taskDialog && (
					<TaskDialog
						key={taskDialog.task?.id ?? taskDialog.memberId ?? 'new'}
						task={taskDialog.task}
						memberId={
							taskDialog.memberId ??
							// One person picked: new tasks start out as theirs.
							(focus.length === 1 ? (focus[0] === EVERYONE ? null : focus[0]) : undefined)
						}
						blank={taskDialog.blank}
						goal={taskDialog.goal}
						onSettings={() => {
							close();
							go('settings');
						}}
						members={members}
						onSave={saveTaskInput}
						onDelete={removeTask}
						onClose={close}
					/>
				)}

				{open?.kind === 'unlock' && <ParentUnlock onClose={close} onDone={open.then} />}
				{open?.kind === 'kidModeStart' && (
					<KidModeStart
						kids={kids}
						needsPin={!!signedIn && signedIn.guardianPins === 0}
						onPick={(id) => {
							close();
							if (page === 'settings') go(home);
							setKidMode(id);
						}}
						onClose={close}
					/>
				)}
				{open?.kind === 'list' && (
					<AddToListSheet
						onClose={close}
						onNewList={() => {
							close();
							follow('lists');
						}}
					/>
				)}
				{open?.kind === 'jar' && <RewardDialog today={today} onClose={close} />}
				{open?.kind === 'good' && <MomentDialog kids={kids} today={today} onClose={close} />}
				{draggingFlyer && (
					<div className={s.flyerDrop} aria-live="polite">
						<span className={s.flyerDropBox}>Drop the flyer to read it</span>
					</div>
				)}
				{open?.kind === 'snap' && (
					<SnapSheet
						photos={open.photos}
						onPhotos={(photos) => setOpen({ kind: 'snap', photos })}
						onFlyer={() => setOpen({ kind: 'capture', photo: open.photos[0], snapped: true })}
						onRecipe={() => {
							setSnappedRecipe(open.photos);
							close();
							follow('recipes');
						}}
						onClose={close}
					/>
				)}
				{open?.kind === 'capture' && (
					<CaptureSheet
						photo={open.photo}
						onBack={open.snapped && open.photo ? () => setOpen({ kind: 'snap', photos: [open.photo!] }) : undefined}
						listenNow={open.listenNow}
						members={members}
						onClose={close}
						onAdded={(text) => setToast({ text })}
					/>
				)}
			</ErrorBoundary>

			{/* The round + at the bottom right: add an event or a task (phones have the bar's + instead). */}
			{/* Today's opens the same menu as the phone's. */}
			{!phoneBar && page === 'today' && <QuickAdd corner actions={quickActions} />}
			{/* Adding needs a parent (the lock in the left bar). */}
			{!phoneBar && page === 'calendar' && parentLock.parent && (
				<Fab label="Add event" onClick={() => setOpen({ kind: 'event', day: newEventDay() })} />
			)}
			{/* Add a task, for no one in particular yet (each kid's card has its own Add a task). */}
			{!phoneBar && page === 'tasks' && parentLock.parent && (
				<Fab label="Add a task or goal" onClick={() => setOpen({ kind: 'task', blank: true })} />
			)}
			{saver.on && (
				<Suspense fallback={null}>
					<ScreenSaver
						photos={saver.photos}
						settings={saver.settings}
						onClose={saver.hide}
						onOpenEvent={(event, day) => {
							saver.hide();
							follow('calendar');
							openEvent(event, day);
						}}
					/>
				</Suspense>
			)}
			{cheer.cheer && <Celebration cheer={cheer.cheer} onDone={cheer.done} />}
			{/* No connection: said at the top of every page (not in kid mode: nothing for them to do about it). */}
			<OfflineBar />
			{/* Just signed in on the website: offer a passkey for next time. */}
			<PasskeyOffer />

			{tour && <Tour stops={TOUR_STOPS} page={page} onPage={go} onDone={endTour} startOnContents={tour.contents} />}

			<Floats>
				{/* "Time to leave" alerts, on whichever page is showing (above the screen saver too). */}
				<LeaveAlerts />
				{toast && <Toast message={toast} onDone={closeToast} />}
			</Floats>
		</>
	);
}
