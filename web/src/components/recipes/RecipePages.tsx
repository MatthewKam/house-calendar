import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cardsPerPage, pageNumbers } from '../../lib/pages';
import s from './Recipes.module.css';

/** How many recipes are a page: of the cards, by how many fit across; more of the rows and the list. */
export const PAGE_SIZE = { cards: cardsPerPage, rows: 20, list: 30 } as const;

/**
 * The recipes a page at a time: only one page shows, and the page menu (« ‹ 1 2 3 › », staying at the top while
 * scrolling) changes it. Given a fresh `key` when the filters or the view change, so it starts again at page 1.
 */
export default function RecipePages<T extends { id: string }>({
	items,
	size: sizeFor,
	scroller,
	listClass,
	render,
}: {
	items: T[];
	/** How many to a page, or how many for so many columns. */
	size: number | ((columns: number) => number);
	/** The scrolling area the list is in. */
	scroller: RefObject<HTMLDivElement | null>;
	listClass: string;
	render: (item: T) => ReactNode;
}) {
	// How many cards fit across: what the styles (.grid) come to here, so it follows the screen, the window and
	// the text size. Known before the first paint.
	const list = useRef<HTMLUListElement>(null);
	const [columns, setColumns] = useState(1);
	useLayoutEffect(() => {
		const el = list.current;
		if (!el) return;
		const count = () => setColumns(getComputedStyle(el).gridTemplateColumns.split(' ').length);
		count();
		const watch = new ResizeObserver(count);
		watch.observe(el);
		return () => watch.disconnect();
	}, []);
	const size = typeof sizeFor === 'number' ? sizeFor : sizeFor(columns);
	const count = Math.ceil(items.length / size);
	// The page's first recipe (its place), not the page's number: turned on its side, with more to a page, it
	// stays on the page with that recipe.
	const [top, setTop] = useState(0);
	// Fewer recipes than before (one deleted, say): the last page there is.
	const current = Math.min(Math.floor(top / size), Math.max(0, count - 1));
	// Where the menu and the list begin. Not the menu itself: it sticks to the top, so it can't say how far down we are.
	const start = useRef<HTMLDivElement>(null);

	// Recipes gone under the menu (its place has scrolled off the top): it casts a shadow over them.
	const [stuck, setStuck] = useState(false);
	useEffect(() => {
		const root = scroller.current;
		const at = start.current;
		if (!root || !at) return;
		const watch = new IntersectionObserver(
			(seen) => {
				const last = seen[seen.length - 1];
				// Not when it's off the bottom instead (a long Cooking today above it).
				setStuck(!last.isIntersecting && last.boundingClientRect.top < root.getBoundingClientRect().top);
			},
			{ root },
		);
		watch.observe(at);
		return () => watch.disconnect();
	}, [scroller]);

	const go = (page: number) => {
		setTop(page * size);
		// The page's top, under the filters.
		requestAnimationFrame(() => {
			const root = scroller.current;
			const at = start.current;
			if (root && at) root.scrollTop += at.getBoundingClientRect().top - root.getBoundingClientRect().top;
		});
	};

	const from = current * size;
	const to = Math.min(from + size, items.length);
	return (
		<>
			<div ref={start} aria-hidden="true" />
			{count > 1 && (
				<nav className={s.pager} data-stuck={stuck || undefined} aria-label="Pages">
					<span className={s.pagerCount}>
						{from + 1}–{to} of {items.length}
					</span>
					<span className={s.pagerPages}>
						<button
							type="button"
							className={s.pagerButton}
							aria-label="First page"
							title="First page"
							disabled={current === 0}
							onClick={() => go(0)}
						>
							«
						</button>
						<button
							type="button"
							className={s.pagerButton}
							aria-label="Page before"
							title="Page before"
							disabled={current === 0}
							onClick={() => go(current - 1)}
						>
							‹
						</button>
						{pageNumbers(count, current).map((p) => (
							<button
								key={p}
								type="button"
								className={s.pagerButton}
								aria-label={`Page ${p + 1}`}
								aria-current={p === current ? 'page' : undefined}
								onClick={() => go(p)}
							>
								{p + 1}
							</button>
						))}
						<button
							type="button"
							className={s.pagerButton}
							aria-label="Next page"
							title="Next page"
							disabled={current >= count - 1}
							onClick={() => go(current + 1)}
						>
							›
						</button>
						<button
							type="button"
							className={s.pagerButton}
							aria-label="Last page"
							title="Last page"
							disabled={current >= count - 1}
							onClick={() => go(count - 1)}
						>
							»
						</button>
					</span>
				</nav>
			)}
			<ul className={listClass} ref={list}>
				{items.slice(from, to).map((item) => (
					<li key={item.id}>{render(item)}</li>
				))}
			</ul>
		</>
	);
}
