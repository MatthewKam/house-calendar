import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { Page } from '../nav/NavBar';
import { Button } from '../ui/Button';
import { around, passOver, placeBubble, whereLabel, type Box, type TourStop } from '../../lib/tour';
import s from './Tour.module.css';

// The app's tour: the page dims, and a lit window moves from one part of the app to the next, each with
// a bubble saying what it is (Back / Next, × to skip). It goes to each part's page itself, scrolls the
// part into view and follows it as the page moves. Nothing under the dimming can be tapped until it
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
const LOOK_MS = 1600;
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

/** Where a part is on screen now: its own box, or (a TourSpot) its children's; the first that shows. */
function find(id: string): { el: Element; box: Box } | null {
	for (const el of document.querySelectorAll(`[data-tour="${id}"]`)) {
		const own = el.getBoundingClientRect();
		if (own.width > 0 && own.height > 0) return { el, box: around([own])! };
		const box = around([...el.children].map((c) => c.getBoundingClientRect()));
		if (box && el.firstElementChild) return { el: el.firstElementChild, box };
	}
	return null;
}

/** The page's button in the nav bar (on a phone, More, for the pages behind it). */
function findNav(page: Page): Box | null {
	return (find(`nav-${page}`) ?? find('nav-more'))?.box ?? null;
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
}: {
	stops: TourStop[];
	/** The page showing, and going to another. */
	page: Page;
	onPage: (page: Page) => void;
	/** Ended: finished (Got it) or skipped (× or Esc). */
	onDone: () => void;
}) {
	const [at, setAt] = useState<{ index: number; dir: 1 | -1 }>({ index: 0, dir: 1 });
	const [box, setBox] = useState<Box | null>(null);
	// The page of the last stop that lit, and whether this stop is the first on a new page (it pauses, then slides in).
	const litPage = useRef<Page | null>(null);
	const [switched, setSwitched] = useState(false);
	// The page's button in the nav bar, lit the whole time the tour is on that page.
	const [navBox, setNavBox] = useState<Box | null>(null);
	const [view, setView] = useState({ w: window.innerWidth, h: window.innerHeight });
	const bubble = useRef<HTMLDivElement>(null);
	const [bubbleH, setBubbleH] = useState(0);
	// When the page showing came up, so a part missing from a page that's been open a while is passed over sooner.
	const pageSince = useRef({ page, at: performance.now() });
	if (pageSince.current.page !== page) pageSince.current = { page, at: performance.now() };
	const stop = stops[at.index];
	const last = at.index === stops.length - 1;

	// Each stop: go to its page, wait for its part, scroll it into view, then follow it each frame
	// (the page scrolling, a card loading above it). A part that never shows is passed over.
	useEffect(() => {
		if (!stop) return;
		if (stop.page !== page) {
			setBox(null);
			onPage(stop.page);
			return;
		}
		let frame = 0;
		let scrolled = false;
		const started = performance.now();
		const look = Math.max(LOOK_OPEN_MS, LOOK_MS - (started - pageSince.current.at));
		const isSwitch = litPage.current !== null && litPage.current !== page;
		setSwitched(isSwitch);
		const tick = () => {
			const nav = findNav(page);
			const navLit = nav && onScreen(grow(nav, NAV_PAD));
			setNavBox((was) => (same(was, navLit) ? was : navLit));
			const found = find(stop.id);
			if (found) {
				if (!scrolled) {
					scrolled = true;
					found.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
				}
				if (!isSwitch || performance.now() - started >= SWITCH_MS) {
					litPage.current = page;
					const b = onScreen(grow(found.box, PAD));
					setBox((was) => (same(was, b) ? was : b));
				}
			} else if (!scrolled && performance.now() - started > look) {
				const then = passOver(stops.length, at.index, at.dir);
				if (then) setAt(then);
				else onDone();
				return;
			}
			frame = requestAnimationFrame(tick);
		};
		setBox(null);
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
		// onPage and onDone may be new each render; the stop and the page are what matter.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [stop, page, at]);

	useEffect(() => {
		const resize = () => setView({ w: window.innerWidth, h: window.innerHeight });
		window.addEventListener('resize', resize);
		return () => window.removeEventListener('resize', resize);
	}, []);

	// The bubble's height, for placing it (its words vary).
	const lit = box !== null;
	useLayoutEffect(() => {
		if (bubble.current) setBubbleH(bubble.current.offsetHeight);
	}, [stop, lit, view.w]);

	const back = () => at.index > 0 && setAt({ index: at.index - 1, dir: -1 });
	const forward = () => (last ? onDone() : setAt({ index: at.index + 1, dir: 1 }));

	// Next takes the keyboard's focus at each stop; arrows go back and forward, Esc skips.
	useEffect(() => {
		if (box) bubble.current?.querySelector<HTMLButtonElement>('[data-next]')?.focus({ preventScroll: true });
	}, [lit, at.index]); // eslint-disable-line react-hooks/exhaustive-deps
	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			if (e.key === 'Escape') onDone();
			else if (e.key === 'ArrowRight') forward();
			else if (e.key === 'ArrowLeft') back();
			else return;
			e.preventDefault();
		};
		window.addEventListener('keydown', key);
		return () => window.removeEventListener('keydown', key);
	});

	if (!stop) return null;
	const width = Math.min(BUBBLE_MAX, view.w - EDGE * 2);
	const place = placeBubble(box, { vw: view.w, vh: view.h, bw: width, bh: bubbleH, gap: GAP, edge: EDGE });
	const nib =
		box && place.side !== 'over' ? Math.min(width - 28, Math.max(14, box.x + box.w / 2 - place.left - 7)) : null;
	const hole = box ? roundBox(box, RADIUS) : '';
	// The nav button stays lit unless the part itself runs over it (two holes overlapping would dim it again).
	const nav = navBox && !(box && overlap(box, navBox)) ? navBox : null;

	return (
		// Taps anywhere but the bubble do nothing while the tour is on.
		<div className={s.tour} onPointerDown={(e) => e.target === e.currentTarget && e.preventDefault()}>
			<svg className={s.dim} width={view.w} height={view.h} aria-hidden="true">
				<path
					d={`M0 0 H${view.w} V${view.h} H0 Z ${hole} ${nav ? roundBox(nav, NAV_RADIUS) : ''}`}
					fillRule="evenodd"
				/>
				{box && <rect className={s.ring} x={box.x} y={box.y} width={box.w} height={box.h} rx={RADIUS} />}
				{nav && <rect className={s.navRing} x={nav.x} y={nav.y} width={nav.w} height={nav.h} rx={NAV_RADIUS} />}
			</svg>
			<div
				ref={bubble}
				key={stop.id}
				className={`${s.bubble} ${box ? (switched ? s.slideIn : s.shown) : s.waiting}`}
				style={{ width, left: place.left, top: place.top }}
				role="dialog"
				aria-modal="true"
				aria-labelledby="tour-title"
				aria-describedby="tour-body"
			>
				{nib !== null && (
					<span className={`${s.nib} ${place.side === 'below' ? s.nibUp : s.nibDown}`} style={{ left: nib }} />
				)}
				<div className={s.head}>
					<span className={s.where}>{whereLabel(stops, at.index)}</span>
					<button className={s.close} onClick={onDone} aria-label="Skip the tour">
						×
					</button>
				</div>
				<h2 id="tour-title" className={s.title}>
					{stop.title}
				</h2>
				<p id="tour-body" className={s.body} aria-live="polite">
					{stop.body}
				</p>
				<div className={s.foot}>
					<span className={s.dots} role="img" aria-label={`Step ${at.index + 1} of ${stops.length}`}>
						{stops.map((st, i) => (
							<span key={st.id} className={`${s.dot} ${i === at.index ? s.dotOn : ''}`} />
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
			</div>
		</div>
	);
}
