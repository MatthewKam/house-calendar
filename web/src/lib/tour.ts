// The app's tour (components/tour/Tour.tsx): the page dims, and a lit window moves from one part of the
// app to the next, each with a bubble saying what it is (Back / Next, × to skip). It goes from page to
// page by itself, phone or tablet. It plays the first time a grown-up opens the app (after the setup
// steps), and again from Settings. Words here; each part it lights is marked with TourSpot (or a
// data-tour attribute) where it's drawn.

import type { Page } from '../components/nav/NavBar';

export interface TourStop {
	/** The data-tour name of the part it lights. */
	id: string;
	/** The page that part is on: the tour goes there first. */
	page: Page;
	title: string;
	body: string;
}

/** Each page's name, as the bubble shows where the tour is ("Calendar · 2 of 3"). */
export const TOUR_PAGE_NAMES: Record<Page, string> = {
	today: 'Today',
	calendar: 'Calendar',
	tasks: 'Tasks',
	lists: 'Lists',
	rewards: 'Rewards',
	photos: 'Photos',
	recipes: 'Recipes',
	settings: 'Settings',
};

/** Every stop, in order. A part that isn't there (no kids yet, say) is passed over. */
export const TOUR_STOPS: TourStop[] = [
	{
		id: 'today-head',
		page: 'today',
		title: 'Welcome to Sprig',
		body: 'Here’s a quick look around. Today is your day at a glance: the time, the date and the weather where you are.',
	},
	{
		id: 'today-calendar',
		page: 'today',
		title: 'What’s on today',
		body: 'Today’s events for the whole family. Tap one to see where it is, who’s going and what to bring.',
	},
	{
		id: 'today-tasks',
		page: 'today',
		title: 'Your tasks',
		body: 'Your own to-dos for today, with a reminder if you want one.',
	},
	{
		id: 'today-kids',
		page: 'today',
		title: 'The kids’ day',
		body: 'Each kid’s tasks and stars for today. Tap to see more.',
	},
	{
		id: 'plus',
		page: 'today',
		title: 'Add anything',
		body: 'The + adds an event, a task or a list item from any page. Say it out loud or snap a flyer, and Sprig fills it in.',
	},
	{
		id: 'calendar-view',
		page: 'calendar',
		title: 'Week or month',
		body: 'Switch between the week and the month, and step back and forward. Today brings you back.',
	},
	{
		id: 'calendar-people',
		page: 'calendar',
		title: 'Just one person',
		body: 'Pick names to see only their events and tasks. Each person has their own color.',
	},
	{
		id: 'calendar-days',
		page: 'calendar',
		title: 'Your calendar',
		body: 'Tap a day to see it, and an event to change it. Your iPhone, Google and team calendars all show here (Settings → Calendars).',
	},
	{
		id: 'tasks-head',
		page: 'tasks',
		title: 'Tasks',
		body: 'Everyday jobs for each kid, and for you. Add your own or pick from ideas for their age.',
	},
	{
		id: 'tasks-kid',
		page: 'tasks',
		title: 'A kid’s list',
		body: 'Tick a task when it’s done and a star flies to their jar. Locked, kids can tick but not change the list.',
	},
	{
		id: 'lists-head',
		page: 'lists',
		title: 'Lists',
		body: 'Shopping and to-do lists the whole family shares. They change on every phone straight away. Choose lists picks which ones show.',
	},
	{
		id: 'lists-card',
		page: 'lists',
		title: 'A list',
		body: 'Tap an item to tick it off. The list’s ⋯ sorts it, shops together, or keeps it in step with Apple Reminders.',
	},
	{
		id: 'rewards-head',
		page: 'rewards',
		title: 'Rewards',
		body: 'Stars fill each kid’s jar. Set what a full jar earns: a trip to the park, a new book, anything.',
	},
	{
		id: 'photos-head',
		page: 'photos',
		title: 'Photos',
		body: 'Family photos and videos, kept together. On a tablet they play as a slideshow when it’s resting.',
	},
	{
		id: 'recipes-head',
		page: 'recipes',
		title: 'Recipes',
		body: 'Add a recipe from a link, a photo or pasted words. Plan dinners, cook today, and share a recipe with anyone.',
	},
	{
		id: 'tour-again',
		page: 'settings',
		title: 'Settings',
		body: 'Your family, calendars, alerts, look and feel, and kid mode. You can take this tour again here any time.',
	},
];

/** Where the bubble says the tour is: the page's name, and which of its stops this is. */
export function whereLabel(stops: TourStop[], index: number): string {
	const stop = stops[index];
	const onPage = stops.filter((s) => s.page === stop.page);
	const name = TOUR_PAGE_NAMES[stop.page];
	if (onPage.length === 1) return name;
	return `${name} · ${onPage.indexOf(stop) + 1} of ${onPage.length}`;
}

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
