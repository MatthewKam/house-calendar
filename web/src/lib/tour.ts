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
		id: 'calendar-view',
		section: 'calendar',
		page: 'calendar',
		spots: ['calendar-view'],
		title: 'Week or month',
		body: 'Switch between the week and the month, and step back and forward. Today brings you back.',
	},
	{
		id: 'calendar-people',
		section: 'calendar',
		page: 'calendar',
		spots: ['calendar-people'],
		title: 'Just one person',
		body: 'Pick names to see only their events and tasks. Each person has their own color.',
	},
	{
		id: 'calendar-days',
		section: 'calendar',
		page: 'calendar',
		spots: ['calendar-days'],
		title: 'Your calendar',
		body: 'Tap a day to see it, and an event to change it. Your iPhone, Google and team calendars all show here (Settings → Calendars).',
	},
	{
		id: 'tasks-head',
		section: 'tasks',
		page: 'tasks',
		spots: ['tasks-head'],
		title: 'Tasks',
		body: 'Everyday jobs for each kid, and for you. Add your own or pick from ideas for their age.',
	},
	{
		id: 'tasks-kid',
		section: 'tasks',
		page: 'tasks',
		spots: ['tasks-kid'],
		title: 'A kid’s list',
		body: 'Tick a task when it’s done and a star flies to their jar. Locked, kids can tick but not change the list.',
	},
	{
		id: 'lists-head',
		section: 'lists',
		page: 'lists',
		spots: ['lists-head'],
		title: 'Lists',
		body: 'Shopping and to-do lists the whole family shares. They change on every phone straight away. Choose lists picks which ones show.',
	},
	{
		id: 'lists-card',
		section: 'lists',
		page: 'lists',
		spots: ['lists-card'],
		title: 'A list',
		body: 'Tap an item to tick it off. The list’s ⋯ sorts it, shops together, or keeps it in step with Apple Reminders.',
	},
	{
		id: 'rewards-head',
		section: 'rewards',
		page: 'rewards',
		spots: ['rewards-head'],
		title: 'Rewards',
		body: 'Stars fill each kid’s jar. Set what a full jar earns: a trip to the park, a new book, anything.',
	},
	{
		id: 'photos-head',
		section: 'photos',
		page: 'photos',
		spots: ['photos-head'],
		title: 'Photos',
		body: 'Family photos and videos, kept together. On a tablet they play as a slideshow when it’s resting.',
	},
	{
		id: 'recipes-head',
		section: 'recipes',
		page: 'recipes',
		spots: ['recipes-head'],
		title: 'Recipes',
		body: 'Add a recipe from a link, a photo or pasted words. Plan dinners, cook today, and share a recipe with anyone.',
	},
	{
		id: 'tour-again',
		section: 'settings',
		page: 'settings',
		spots: ['tour-again'],
		title: 'Settings',
		body: 'Your family, calendars, alerts, look and feel, and kid mode. You can take this tour again here any time.',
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
