// The app's tour (components/tour/Tour.tsx): the page dims, and a lit window moves from one part of the
// app to the next, each with a bubble saying what it is (Back / Next, Contents to jump to a section,
// Leave tour). It goes from page to page by itself, phone or tablet. It plays the first time a grown-up
// opens the app (after the setup steps), and again from Settings (starting on its contents). Words
// here; each part it lights is marked with TourSpot (or a data-tour attribute) where it's drawn.

import { useSyncExternalStore } from 'react';
import type { Page } from '../components/nav/NavBar';

/** The tour's sections, in order: its contents, and the name the bubble shows ("Lists · 3 of 4"). */
export const TOUR_SECTIONS = [
	{ id: 'today', name: 'Today' },
	{ id: 'calendar', name: 'Calendar' },
	{ id: 'tasks', name: 'Tasks' },
	{ id: 'lists', name: 'Lists' },
	{ id: 'rewards', name: 'Rewards' },
	{ id: 'photos', name: 'Photos' },
	{ id: 'recipes', name: 'Recipes' },
	{ id: 'say', name: 'Say it' },
	{ id: 'snap', name: 'Snap it' },
	{ id: 'settings', name: 'Settings' },
] as const;
export type TourSection = (typeof TOUR_SECTIONS)[number]['id'];

/** What a page shows while the tour is at a stop, beyond what it lights (pages read it with useTourScene). */
export interface TourScene {
	/** The calendar in month or week view, whatever's been picked (put back when the tour moves on). */
	calendarView?: 'month' | 'week';
	/** Recipes: the first recipe open. */
	recipe?: boolean;
}

export interface TourStop {
	/** This stop, among them all. */
	id: string;
	section: TourSection;
	/** The page its part is on: the tour goes there first. */
	page: Page;
	/**
	 * The data-tour names of the part it lights: the first one there (a tablet's side-bar button, else the
	 * phone's +, say). None there: the bubble shows in the middle, the page's nav button lit.
	 */
	spots: string[];
	/** None of its spots there: passed over, not shown in the middle (a part some devices never have). */
	skipIfMissing?: boolean;
	scene?: TourScene;
	title: string;
	body: string;
}

/** Every stop, in order. */
export const TOUR_STOPS: TourStop[] = [
	{
		id: 'today-head',
		section: 'today',
		page: 'today',
		spots: ['today-head'],
		title: 'Welcome to Sprig',
		body: 'Here’s a quick look around. Today is your day at a glance: the time, the date and the weather where you are.',
	},
	{
		id: 'today-calendar',
		section: 'today',
		page: 'today',
		spots: ['today-calendar'],
		title: 'What’s on today',
		body: 'Today’s events for the whole family. Tap one to see where it is, who’s going and what to bring.',
	},
	{
		id: 'today-tasks',
		section: 'today',
		page: 'today',
		spots: ['today-tasks'],
		title: 'Your tasks',
		body: 'Your own to-dos for today, with a reminder if you want one.',
	},
	{
		id: 'today-kids',
		section: 'today',
		page: 'today',
		spots: ['today-kids'],
		title: 'The kids’ day',
		body: 'Each kid’s tasks and stars for today. Tap to see more.',
	},
	{
		id: 'today-plus',
		section: 'today',
		page: 'today',
		spots: ['plus'],
		title: 'Add anything',
		body: 'The + adds an event, a task or a list item from any page. Say it out loud or snap a flyer, and Sprig fills it in.',
	},
	{
		id: 'calendar-month',
		section: 'calendar',
		page: 'calendar',
		spots: ['calendar-days'],
		scene: { calendarView: 'month' },
		title: 'The month',
		body: 'The whole month at a glance, everyone’s events in their own color. The Week / Month switch at the top flips between the two.',
	},
	{
		id: 'calendar-week',
		section: 'calendar',
		page: 'calendar',
		spots: ['calendar-days'],
		scene: { calendarView: 'week' },
		title: 'The week',
		body: 'Each day hour by hour, so you can see what overlaps. ‹ and › step through the weeks, and Today brings you back.',
	},
	{
		id: 'calendar-event',
		section: 'calendar',
		page: 'calendar',
		spots: ['calendar-event'],
		scene: { calendarView: 'week' },
		title: 'Open an event',
		body: 'Tap an event to see where and when, who’s going, the weather there and what to bring. You can change it from there too.',
	},
	{
		id: 'calendar-add',
		section: 'calendar',
		page: 'calendar',
		spots: ['add', 'plus'],
		title: 'Add an event',
		body: 'The + adds an event: its name, day and time, who’s going, and a reminder. Your iPhone, Google and team calendars show here too (Settings → Calendars).',
	},
	{
		id: 'tasks-add',
		section: 'tasks',
		page: 'tasks',
		spots: ['add', 'plus'],
		title: 'Add a task',
		body: 'The + adds a task or a goal for a kid: every day, some days, or just once. Stuck? Pick from ideas for their age.',
	},
	{
		id: 'tasks-kid',
		section: 'tasks',
		page: 'tasks',
		spots: ['tasks-kid'],
		title: 'Their list',
		body: 'Kids tick off their own tasks as they finish them, and each one sends a star to their jar. Locked, they can tick but not change the list.',
	},
	{
		id: 'lists-add',
		section: 'lists',
		page: 'lists',
		spots: ['add', 'plus'],
		title: 'Add a list',
		body: 'The + starts a new list: groceries, packing, to-dos. The whole family shares it, and it changes on every phone straight away.',
	},
	{
		id: 'lists-choose',
		section: 'lists',
		page: 'lists',
		spots: ['lists-choose'],
		title: 'Choose lists',
		body: 'Pick which lists show here, so the page has just the ones you use.',
	},
	{
		id: 'lists-sync',
		section: 'lists',
		page: 'lists',
		spots: ['list-menu'],
		title: 'Sync with Reminders',
		body: 'A list’s ⋯ can link it to a list in Apple Reminders, so the two stay the same: tick it off in either one.',
	},
	{
		id: 'lists-together',
		section: 'lists',
		page: 'lists',
		spots: ['list-shopping'],
		title: 'Shop together',
		body: 'Shopping with someone? Turn on Shopping together and you’ll each see what the other ticks off as you go, so nobody buys it twice.',
	},
	{
		id: 'rewards-add',
		section: 'rewards',
		page: 'rewards',
		spots: ['add', 'plus'],
		title: 'Make a reward',
		body: 'The + makes a reward jar: what it earns and how many stars it takes. Give it to one kid, or to several, adding their stars together or each filling it.',
	},
	{
		id: 'rewards-use',
		section: 'rewards',
		page: 'rewards',
		spots: ['rewards-use', 'rewards-kid'],
		title: 'Use stars',
		body: 'Stars a kid earns wait here until they choose a jar. Tap Use stars, then the jar to put them in.',
	},
	{
		id: 'rewards-earned',
		section: 'rewards',
		page: 'rewards',
		spots: ['rewards-earned'],
		title: 'Earned',
		body: 'A full jar waits here until you give the reward. Tap Redeem when you do.',
	},
	{
		id: 'photos-add',
		section: 'photos',
		page: 'photos',
		spots: ['add', 'plus'],
		title: 'Add photos and videos',
		body: 'The + adds photos and videos from this device, as many as you like. They’re kept together for the whole family.',
	},
	{
		id: 'photos-saver',
		section: 'photos',
		page: 'photos',
		spots: ['photos-saver'],
		title: 'Screen saver',
		body: 'On a tablet or computer, your photos play as a slideshow when it’s resting. Pick which ones show, and how fast.',
	},
	{
		id: 'recipes-add',
		section: 'recipes',
		page: 'recipes',
		spots: ['add', 'plus'],
		title: 'Add a recipe',
		body: 'The + adds a recipe from a link, a photo of a cookbook page, or words you paste. Sprig sorts out the ingredients and the steps.',
	},
	{
		id: 'recipes-ideas',
		section: 'recipes',
		page: 'recipes',
		spots: ['recipes-ideas'],
		title: 'Dish ideas',
		body: 'Out of ideas? Dish ideas suggests dishes to try, kept clear of anyone’s allergies.',
	},
	{
		id: 'recipes-plan',
		section: 'recipes',
		page: 'recipes',
		spots: ['recipes-plan'],
		title: 'Plan ahead',
		body: 'Plan ahead puts recipes on the days of this week and next, so everyone knows what’s for dinner.',
	},
	{
		id: 'recipes-groceries',
		section: 'recipes',
		page: 'recipes',
		spots: ['recipe-groceries'],
		scene: { recipe: true },
		title: 'Make a grocery list',
		body: 'Tick what you already have, then one tap puts the rest on your Groceries list, under the recipe’s name.',
	},
	{
		id: 'recipes-cook',
		section: 'recipes',
		page: 'recipes',
		spots: ['recipe-cook'],
		scene: { recipe: true },
		title: 'Cook together',
		body: 'Start cooking to go step by step with timers. Cook together gives a code, so someone on another phone can follow along and tick steps with you.',
	},
	{
		id: 'recipes-share',
		section: 'recipes',
		page: 'recipes',
		spots: ['recipe-share'],
		scene: { recipe: true },
		title: 'Send a link',
		body: 'Share sends a link to anyone, even without Sprig: they can read the recipe on any phone for a week, or join you cooking.',
	},
	{
		id: 'say',
		section: 'say',
		page: 'today',
		spots: ['say-it', 'plus'],
		title: 'Say it',
		body: 'Tap Say it (on a phone, it’s in the +) and talk: “Swim lesson Saturday at 10” or “add milk to groceries”. Sprig works out what it is and fills it in for you to check.',
	},
	{
		id: 'snap',
		section: 'snap',
		page: 'today',
		spots: ['snap-it', 'plus'],
		title: 'Snap it',
		body: 'Snap a flyer, a school letter or a recipe (on a phone, Snap is in the +). Sprig reads it and fills in the event or the recipe for you to check.',
	},
	{
		id: 'settings-family',
		section: 'settings',
		page: 'settings',
		spots: ['settings-family'],
		title: 'Your family',
		body: 'Add everyone here: grown-ups and kids, each with a color, a birthday and any allergies.',
	},
	{
		id: 'settings-look',
		section: 'settings',
		page: 'settings',
		spots: ['settings-look-and-feel'],
		title: 'Look and feel',
		body: 'Light or dark, your color, a texture and the text size: make Sprig yours on each device.',
	},
	{
		id: 'settings-screen',
		section: 'settings',
		page: 'settings',
		spots: ['settings-screen'],
		skipIfMissing: true,
		title: 'Set the screen',
		body: 'For a tablet or a screen on the wall: wall mode, the photo screen saver, and kid mode for the little ones.',
	},
	{
		id: 'settings-users',
		section: 'settings',
		page: 'settings',
		spots: ['settings-users'],
		title: 'Users',
		body: 'Invite the other grown-ups so they have Sprig on their own phones. You can take this tour again from Settings any time.',
	},
];

/** A section's name. */
export const sectionName = (id: TourSection) => TOUR_SECTIONS.find((x) => x.id === id)!.name;

/** The sections the tour has stops in, in order, each with its first stop and how many. */
export function contents(stops: TourStop[]): { id: TourSection; name: string; first: number; count: number }[] {
	return TOUR_SECTIONS.flatMap(({ id, name }) => {
		const first = stops.findIndex((st) => st.section === id);
		return first < 0 ? [] : [{ id, name, first, count: stops.filter((st) => st.section === id).length }];
	});
}

/** Which of its section's stops this is, and how many there are. */
export function inSection(stops: TourStop[], index: number): { at: number; of: number } {
	const mine = stops.filter((st) => st.section === stops[index].section);
	return { at: mine.indexOf(stops[index]), of: mine.length };
}

/** Where the bubble says the tour is: the section's name, and which of its stops this is. */
export function whereLabel(stops: TourStop[], index: number): string {
	const name = sectionName(stops[index].section);
	const { at, of } = inSection(stops, index);
	return of === 1 ? name : `${name} · ${at + 1} of ${of}`;
}

// What the pages show for the stop the tour is at (TourScene): set by the tour, read by the pages.
let scene: TourScene = {};
const watchers = new Set<() => void>();
export function setTourScene(next: TourScene) {
	if (next.calendarView === scene.calendarView && next.recipe === scene.recipe) return;
	scene = next;
	for (const w of watchers) w();
}
const watch = (w: () => void) => {
	watchers.add(w);
	return () => watchers.delete(w);
};
/** The tour's scene for this page: empty when the tour's off or wants nothing changed. */
export const useTourScene = () => useSyncExternalStore(watch, () => scene);

/**
 * After a stop whose part isn't there: the next one in the same direction, or, going back from the
 * first, the next one forward. Null when there's nothing left that way (going forward: the tour ends).
 */
export function passOver(count: number, index: number, dir: 1 | -1): { index: number; dir: 1 | -1 } | null {
	const next = index + dir;
	if (next >= count) return null;
	if (next < 0) return index + 1 < count ? { index: index + 1, dir: 1 } : null;
	return { index: next, dir };
}

/** A box on the screen: a part's place, from its own or (display: contents) its children's. */
export interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

/** The smallest box around all of these; null when there are none, or none with any size. */
export function around(rects: { left: number; top: number; right: number; bottom: number }[]): Box | null {
	const real = rects.filter((r) => r.right > r.left && r.bottom > r.top);
	if (!real.length) return null;
	const left = Math.min(...real.map((r) => r.left));
	const top = Math.min(...real.map((r) => r.top));
	const right = Math.max(...real.map((r) => r.right));
	const bottom = Math.max(...real.map((r) => r.bottom));
	return { x: left, y: top, w: right - left, h: bottom - top };
}

/** How the bubble's room is shared out: its size, and the gaps it keeps. */
interface Room {
	/** The screen. */
	vw: number;
	vh: number;
	/** The bubble. */
	bw: number;
	bh: number;
	/** Between the lit part and the bubble, and from the screen's edges. */
	gap: number;
	edge: number;
}

/**
 * Where the bubble goes: under the lit part if there's room, else over it, else (a tall part) at the
 * screen's bottom, on top of it. Across: centred on the part, kept on screen.
 */
export function placeBubble(box: Box | null, r: Room): { left: number; top: number; side: 'below' | 'above' | 'over' } {
	const left = (centre: number) => Math.round(Math.min(r.vw - r.edge - r.bw, Math.max(r.edge, centre - r.bw / 2)));
	if (!box) return { left: left(r.vw / 2), top: Math.round((r.vh - r.bh) / 2), side: 'over' };
	const x = left(box.x + box.w / 2);
	const below = box.y + box.h + r.gap;
	if (below + r.bh <= r.vh - r.edge) return { left: x, top: Math.round(below), side: 'below' };
	const above = box.y - r.gap - r.bh;
	if (above >= r.edge) return { left: x, top: Math.round(above), side: 'above' };
	return { left: x, top: Math.round(Math.max(r.edge, r.vh - r.edge - r.bh)), side: 'over' };
}
