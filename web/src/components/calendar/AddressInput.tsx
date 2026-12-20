import { useEffect, useRef, useState } from 'react';
import { api } from '../../lib/api';
import { PHONE, useMediaQuery } from '../../lib/useMediaQuery';
import s from './styles/EventDialog.module.css';

type Place = Awaited<ReturnType<typeof api.places>>[number];

/** Moves `el` up to the top of the nearest box that scrolls (only that one: scrollIntoView would move the
 *  page and its header too). Near the end of the page, there's room made under it, only as much as that
 *  takes. */
function toTop(el: HTMLElement) {
	// iOS slides the whole page up to show the field over the keyboard, taking the header with it: the
	// page never scrolls in Sprig, so put it back.
	window.scrollTo(0, 0);
	document.documentElement.scrollTop = 0;
	let box = el.parentElement;
	while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
	if (!box) return;
	// Below a header pinned to the top of that box (a sheet's title and ✕).
	let gap = parseFloat(getComputedStyle(el).scrollMarginTop) || 0;
	// (Pinned inside the box's padding: its top counts from there.)
	const pad = parseFloat(getComputedStyle(box).paddingTop) || 0;
	for (const child of box.children) {
		const css = getComputedStyle(child);
		if (css.position === 'sticky' && css.top !== 'auto')
			gap += Math.max(0, pad + parseFloat(css.top) + (child as HTMLElement).offsetHeight);
	}
	const top = box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - gap;
	const room = parseFloat(el.style.marginBottom) || 0;
	const below = box.scrollHeight - room - top;
	el.style.marginBottom = `${Math.max(0, Math.ceil(box.clientHeight - below))}px`;
	box.scrollTo({ top, behavior: 'smooth' });
}

/**
 * The event's address, with places suggested as you type (near home first). Tap one to fill it in;
 * or keep typing, it's still just text. With no Google key on the server, there are no suggestions.
 * On a phone, as soon as it's tapped, the field moves up to the top of what scrolls (with room made
 * under it if need be), so the suggestions show above the keyboard.
 */
export default function AddressInput({
	value,
	onChange,
	placeholder = 'Address (optional), for travel time',
	label = 'Address',
}: {
	value: string;
	onChange: (v: string) => void;
	placeholder?: string;
	label?: string;
}) {
	const [places, setPlaces] = useState<Place[]>([]);
	const [open, setOpen] = useState(false);
	const [active, setActive] = useState(-1);
	// Only look things up for what was typed (not the saved address, or a suggestion just picked).
	const [typed, setTyped] = useState(false);
	// Typing then picking counts as one lookup with Google.
	const session = useRef(crypto.randomUUID?.() ?? String(Math.random()));

	useEffect(() => {
		const q = value.trim();
		if (!typed || q.length < 3) return setPlaces([]);
		const stop = new AbortController();
		// Wait for a pause in typing.
		const timer = setTimeout(() => {
			api.places(q, session.current, stop.signal).then(
				(p) => {
					setPlaces(p);
					setActive(-1);
				},
				() => setPlaces([]),
			);
		}, 250);
		return () => {
			clearTimeout(timer);
			stop.abort();
		};
	}, [value, typed]);

	const pick = (p: Place) => {
		onChange(p.text);
		setTyped(false);
		setPlaces([]);
		session.current = crypto.randomUUID?.() ?? String(Math.random());
	};
	const showing = open && places.length > 0;
	const phone = useMediaQuery(PHONE);
	const field = useRef<HTMLDivElement>(null);
	// Up to the top once tapped, and again once the keyboard is in (the screen gets shorter, and iOS
	// moves the page as the keyboard comes).
	const room = phone && open;
	useEffect(() => {
		const el = field.current;
		if (!room || !el) return;
		const up = () => toTop(el);
		const first = requestAnimationFrame(up);
		const later = setTimeout(up, 350);
		window.visualViewport?.addEventListener('resize', up);
		return () => {
			cancelAnimationFrame(first);
			clearTimeout(later);
			window.visualViewport?.removeEventListener('resize', up);
			el.style.marginBottom = '';
		};
	}, [room]);

	return (
		<div ref={field} className={s.addressField}>
			<input
				className={s.locationInput}
				placeholder={placeholder}
				value={value}
				maxLength={300}
				aria-label={label}
				autoComplete="off"
				role="combobox"
				aria-expanded={showing}
				aria-controls="address-suggestions"
				onChange={(e) => {
					onChange(e.target.value);
					setTyped(true);
					setOpen(true);
				}}
				onFocus={() => setOpen(true)}
				// Long enough for a tap on a suggestion to land first.
				onBlur={() => setTimeout(() => setOpen(false), 150)}
				onKeyDown={(e) => {
					if (!showing) return;
					if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
						e.preventDefault();
						const step = e.key === 'ArrowDown' ? 1 : -1;
						setActive((a) => (a + step + places.length) % places.length);
					} else if (e.key === 'Enter' && active >= 0) {
						e.preventDefault();
						pick(places[active]);
					} else if (e.key === 'Escape') {
						e.stopPropagation();
						setOpen(false);
					}
				}}
			/>
			{showing && (
				<ul className={s.suggestions} id="address-suggestions" role="listbox">
					{places.map((p, i) => (
						<li key={p.text} role="option" aria-selected={i === active}>
							<button
								type="button"
								className={`${s.suggestion} ${i === active ? s.suggestionActive : ''}`}
								onPointerDown={(e) => e.preventDefault()}
								onClick={() => pick(p)}
							>
								<span className={s.suggestionMain}>{p.main}</span>
								{p.secondary && <span className={s.suggestionMore}>{p.secondary}</span>}
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	);
}
