import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Page } from '../nav/NavBar';
import { Button } from '../ui/Button';
import {
	around,
	contents,
	inSection,
	passOver,
	placeBubble,
	setTourScene,
	whereLabel,
	type Box,
	type TourStop,
} from '../../lib/tour';
import s from './Tour.module.css';

// The app's tour: the page dims, and a lit window moves from one part of the app to the next, each with
// a bubble saying what it is (Back / Next, Contents to jump to a section, Leave tour). It goes to each
// part's page itself, scrolls the part into view and follows it as the page moves. Nothing under the dimming can be tapped until it
// ends. Words and the order in lib/tour.ts.

/** Room around a lit part, and its corners; and around the lit page's button in the nav bar. */
const PAD = 6;
const RADIUS = 14;
const NAV_PAD = 3;
const NAV_RADIUS = 12;
/** Between the lit part and the bubble, and from the screen's edges. */
const GAP = 14;
const EDGE = 12;
const BUBBLE_MAX = 380;
/** How long to look for a part on a page that's just opened (it may still be loading), and on one that's been open a while. */
const LOOK_MS = 1400;
const LOOK_OPEN_MS = 250;
/** On to another page: the pause before its first part lights and the bubble slides down to it. */
const SWITCH_MS = 450;

/** A part of the app the tour can light: wraps it without changing its layout. */
export function TourSpot({ id, children }: { id: string; children: ReactNode }) {
	return (
		<div data-tour={id} className={s.spot}>
			{children}
		</div>
	);
}

/**
 * Where a part is on screen now: its own box, or (a TourSpot) its children's. Of several (each list's
 * button, every event), the first on screen, else the first that shows.
 */
function find(id: string): { el: Element; box: Box } | null {
	let first: { el: Element; box: Box } | null = null;
	for (const el of document.querySelectorAll(`[data-tour="${id}"]`)) {
		const own = el.getBoundingClientRect();
		const found =
			own.width > 0 && own.height > 0
				? { el, box: around([own])! }
				: el.firstElementChild && around([...el.children].map((c) => c.getBoundingClientRect()));
		if (!found) continue;
		const part = 'el' in found ? found : { el: el.firstElementChild!, box: found };
		const { x, y, w, h } = part.box;
		if (x < window.innerWidth && y < window.innerHeight && x + w > 0 && y + h > 0) return part;
		first ??= part;
	}
	return first;
}

/** The first of these parts that's on screen. */
function findFirst(ids: string[]): { el: Element; box: Box } | null {
	for (const id of ids) {
		const found = find(id);
		if (found) return found;
	}
	return null;
}

/**
 * The page's button in the nav bar (on a phone, More, for the pages behind it); null while something's
 * over it (a recipe open full screen on a phone covers the bar).
 */
function findNav(page: Page): Box | null {
	const nav = find(`nav-${page}`) ?? find('nav-more');
	if (!nav) return null;
	const { x, y, w, h } = nav.box;
	// What's on top there, under the tour's own dimming.
	const top = document.elementsFromPoint(x + w / 2, y + h / 2).find((el) => !el.closest('[data-tour-layer]'));
	return top && nav.el.contains(top) ? nav.box : null;
}

/** A box grown by `pad` all round. */
const grow = (b: Box, pad: number): Box => ({ x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 });
const same = (a: Box | null, b: Box | null) =>
	a === b || (!!a && !!b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h);
const overlap = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A box cut to the screen (less its scroll bar), so a part running past the edge stays ringed all round. */
function onScreen(b: Box): Box {
	const right = Math.min(b.x + b.w, document.documentElement.clientWidth - 2);
	const bottom = Math.min(b.y + b.h, document.documentElement.clientHeight - 2);
	const x = Math.max(2, b.x);
	const y = Math.max(2, b.y);
	return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
}

/** A rounded box, as an SVG path (a hole in the dimming). */
function roundBox(b: Box, r: number): string {
	return (
		`M${b.x + r} ${b.y} H${b.x + b.w - r} A${r} ${r} 0 0 1 ${b.x + b.w} ${b.y + r} ` +
		`V${b.y + b.h - r} A${r} ${r} 0 0 1 ${b.x + b.w - r} ${b.y + b.h} ` +
		`H${b.x + r} A${r} ${r} 0 0 1 ${b.x} ${b.y + b.h - r} ` +
		`V${b.y + r} A${r} ${r} 0 0 1 ${b.x + r} ${b.y} Z`
	);
}

export default function Tour({
	stops,
	page,
	onPage,
	onDone,
	startOnContents = false,
}: {
	stops: TourStop[];
	/** The page showing, and going to another. */
	page: Page;
	onPage: (page: Page) => void;
	/** Ended: finished (Got it) or left (Leave tour, or Esc). */
	onDone: () => void;
	/** Open on the contents (from Settings), to start at the beginning or jump to a section. */
	startOnContents?: boolean;
}) {
	const [at, setAt] = useState<{ index: number; dir: 1 | -1 }>({ index: 0, dir: 1 });
	// Not started: the contents, waiting for a pick. Contents open mid-tour: over the stop it's at.
	const [started, setStarted] = useState(!startOnContents);
	const [showContents, setShowContents] = useState(startOnContents);
	const [box, setBox] = useState<Box | null>(null);
	// The bubble showing: its part lit, or (the part not there) in the middle of the screen.
	const [ready, setReady] = useState(false);
	// The page of the last stop that showed, and whether this stop is the first on a new page (it pauses, then slides in).
	const litPage = useRef<Page | null>(null);
	const [switched, setSwitched] = useState(false);
	// The page's button in the nav bar, lit the whole time the tour is on that page.
	const [navBox, setNavBox] = useState<Box | null>(null);
	const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
	const bubble = useRef<HTMLDivElement>(null);
	const [bubbleH, setBubbleH] = useState(0);
	// When the page showing came up, so a part missing from a page that's been open a while is given up on sooner.
	const pageSince = useRef({ page, at: performance.now() });
	if (pageSince.current.page !== page) pageSince.current = { page, at: performance.now() };
	const stop = stops[at.index];
	const last = at.index === stops.length - 1;
	const onContents = showContents || !started;

	// Each stop: set the page's scene (month view, a recipe open), go to its page, wait for its part,
	// scroll it into view, then follow it each frame (the page scrolling, a card loading above it). A part
	// that never shows: the bubble in the middle (or, for a part some devices never have, the next stop).
	useEffect(() => {
		if (!started || !stop) return;
		setTourScene(stop.scene ?? {});
		if (stop.page !== page) {
			setBox(null);
			setReady(false);
			onPage(stop.page);
			return;
		}
		let frame = 0;
		let scrolled = false;
		let gaveUp = false;
		const t0 = performance.now();
		const look = Math.max(LOOK_OPEN_MS, LOOK_MS - (t0 - pageSince.current.at));
		const isSwitch = litPage.current !== null && litPage.current !== page;
		setSwitched(isSwitch);
		const tick = () => {
			const nav = findNav(page);
			const navLit = nav && onScreen(grow(nav, NAV_PAD));
			setNavBox((was) => (same(was, navLit) ? was : navLit));
			const waited = performance.now() - t0;
			const found = findFirst(stop.spots);
			if (found) {
				if (!scrolled) {
					scrolled = true;
					found.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
				}
				if (!isSwitch || waited >= SWITCH_MS) {
					litPage.current = page;
					const b = onScreen(grow(found.box, PAD));
					setBox((was) => (same(was, b) ? was : b));
					setReady(true);
				}
			} else {
				setBox(null);
				if (!gaveUp && waited > look) {
					if (stop.skipIfMissing) {
						const then = passOver(stops.length, at.index, at.dir);
						if (then) setAt(then);
						else onDone();
						return;
					}
					gaveUp = true;
					litPage.current = page;
					setReady(true);
				}
			}
			frame = requestAnimationFrame(tick);
		};
		setBox(null);
		setReady(false);
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
		// onPage and onDone may be new each render; the stop and the page are what matter.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [stop, page, at, started]);
	// Ended: the pages back as they were.
	useEffect(() => () => setTourScene({}), []);

	useEffect(() => {
		const resize = () => setView({ w: window.innerWidth, h: window.innerHeight });
		window.addEventListener('resize', resize);
		return () => window.removeEventListener('resize', resize);
	}, []);

	// The bubble's height, for placing it (its words vary).
	const lit = box !== null;
	useLayoutEffect(() => {
		if (bubble.current) setBubbleH(bubble.current.offsetHeight);
	}, [stop, lit, ready, onContents, view.w]);

	const back = () => at.index > 0 && setAt({ index: at.index - 1, dir: -1 });
	const forward = () => (last ? onDone() : setAt({ index: at.index + 1, dir: 1 }));
	const jump = (index: number) => {
		setShowContents(false);
		setStarted(true);
		setAt({ index, dir: 1 });
	};

	// Next (or, on the contents, the first choice) takes the keyboard's focus; arrows go back and
	// forward, Esc leaves.
	useEffect(() => {
		if (ready || onContents)
			bubble.current?.querySelector<HTMLButtonElement>('[data-next]')?.focus({ preventScroll: true });
	}, [ready, onContents, at.index]);
	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			if (e.key === 'Escape') onDone();
			else if (e.key === 'ArrowRight' && !onContents) forward();
			else if (e.key === 'ArrowLeft' && !onContents) back();
			else return;
			e.preventDefault();
		};
		window.addEventListener('keydown', key);
		return () => window.removeEventListener('keydown', key);
	});

	if (!stop) return null;
	const width = Math.min(BUBBLE_MAX, view.w - EDGE * 2);
	const shownBox = started ? box : null;
	const place = placeBubble(shownBox, { vw: view.w, vh: view.h, bw: width, bh: bubbleH, gap: GAP, edge: EDGE });
	const nib =
		shownBox && place.side !== 'over'
			? Math.min(width - 28, Math.max(14, shownBox.x + shownBox.w / 2 - place.left - 7))
			: null;
	const hole = shownBox ? roundBox(shownBox, RADIUS) : '';
	// The nav button stays lit unless the part itself runs over it (two holes overlapping would dim it again).
	const nav = started && navBox && !(shownBox && overlap(shownBox, navBox)) ? navBox : null;
	const visible = onContents ? s.shown : ready ? (switched ? s.slideIn : s.shown) : s.waiting;
	const mine = inSection(stops, at.index);
	const leave = (
		<Button variant="link" size="sm" onClick={onDone}>
			Leave tour
		</Button>
	);

	return (
		// Taps anywhere but the bubble do nothing while the tour is on.
		<div className={s.tour} data-tour-layer onPointerDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
			<svg className={s.dim} width={view.w} height={view.h} aria-hidden="true">
				<path
					d={`M0 0 H${view.w} V${view.h} H0 Z ${hole} ${nav ? roundBox(nav, NAV_RADIUS) : ''}`}
					fillRule="evenodd"
				/>
				{shownBox && (
					<rect className={s.ring} x={shownBox.x} y={shownBox.y} width={shownBox.w} height={shownBox.h} rx={RADIUS} />
				)}
				{nav && <rect className={s.navRing} x={nav.x} y={nav.y} width={nav.w} height={nav.h} rx={NAV_RADIUS} />}
			</svg>
			<div
				ref={bubble}
				key={onContents ? 'contents' : stop.id}
				className={`${s.bubble} ${visible}`}
				style={{ width, left: place.left, top: place.top }}
				role="dialog"
				aria-modal="true"
				aria-labelledby="tour-title"
				aria-describedby={onContents ? undefined : 'tour-body'}
			>
				{nib !== null && (
					<span className={`${s.nib} ${place.side === 'below' ? s.nibUp : s.nibDown}`} style={{ left: nib }} />
				)}
				{onContents ? (
					<>
						<div className={s.head}>
							<h2 id="tour-title" className={s.title}>
								The tour
							</h2>
							{leave}
						</div>
						{!started && (
							<Button data-next variant="primary" onClick={() => jump(0)}>
								Start from the beginning
							</Button>
						)}
						<p className={s.body}>{started ? 'Jump to a part:' : 'Or jump to a part:'}</p>
						<ul className={s.toc}>
							{contents(stops).map((sec, i) => (
								<li key={sec.id}>
									<button
										type="button"
										className={`${s.tocItem} ${started && sec.id === stop.section ? s.tocOn : ''}`}
										aria-current={started && sec.id === stop.section ? 'step' : undefined}
										data-next={started && i === 0 ? true : undefined}
										onClick={() => jump(sec.first)}
									>
										<span>{sec.name}</span>
										<span className={s.tocCount}>{sec.count === 1 ? '1 stop' : `${sec.count} stops`}</span>
									</button>
								</li>
							))}
						</ul>
						{started && (
							<div className={s.foot}>
								<span className={s.dots} />
								<Button variant="quiet" onClick={() => setShowContents(false)}>
									Back to the tour
								</Button>
							</div>
						)}
					</>
				) : (
					<>
						<div className={s.head}>
							<span className={s.where}>{whereLabel(stops, at.index)}</span>
							<span className={s.headButtons}>
								<Button variant="link" size="sm" onClick={() => setShowContents(true)}>
									Contents
								</Button>
								{leave}
							</span>
						</div>
						<h2 id="tour-title" className={s.title}>
							{stop.title}
						</h2>
						<p id="tour-body" className={s.body} aria-live="polite">
							{stop.body}
						</p>
						<div className={s.foot}>
							<span className={s.dots} role="img" aria-label={`Step ${mine.at + 1} of ${mine.of} here`}>
								{mine.of > 1 &&
									Array.from({ length: mine.of }, (_, i) => (
										<span key={i} className={`${s.dot} ${i === mine.at ? s.dotOn : ''}`} />
									))}
							</span>
							{at.index > 0 && (
								<Button variant="quiet" onClick={back}>
									Back
								</Button>
							)}
							<Button data-next variant="primary" onClick={forward}>
								{last ? 'Got it' : 'Next'}
							</Button>
						</div>
					</>
				)}
			</div>
		</div>
	);
}
