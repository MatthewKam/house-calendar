import { useCallback, useEffect, useState, type RefObject } from 'react';
import { PHONE, useMediaQuery } from './useMediaQuery';

/** The nearest box around `el` that scrolls. */
function scroller(el: HTMLElement) {
	let box = el.parentElement;
	while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
	return box;
}

/** Room added at the end of a box, so a field near the end can still reach the top. */
const ROOM = 'data-typing-room';
function removeRoom(el: HTMLElement) {
	scroller(el)?.querySelector(`:scope > [${ROOM}]`)?.remove();
}

/** A shared size (app.css), in pixels. */
function space(el: HTMLElement, name: string) {
	const value = getComputedStyle(el).getPropertyValue(name).trim();
	const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
	return value.endsWith('rem') ? parseFloat(value) * rem : parseFloat(value) || 0;
}

/**
 * Moves `el` up to the top of the nearest box that scrolls, with a little padding and below a header
 * pinned there (a sheet's title and ✕), the rest following under it. Only that box moves (scrollIntoView
 * would move the page and its header too). Near the end, room is added after everything else, only as
 * much as that takes.
 */
function toTop(el: HTMLElement) {
	// iOS slides the whole page up to show the field over the keyboard, taking the header with it: the
	// page never scrolls in Sprig, so put it back.
	window.scrollTo(0, 0);
	document.documentElement.scrollTop = 0;
	const box = scroller(el);
	if (!box) return;
	let gap = space(el, '--space-3');
	// (Pinned inside the box's padding: its top counts from there.)
	const pad = parseFloat(getComputedStyle(box).paddingTop) || 0;
	for (const child of box.children) {
		const css = getComputedStyle(child);
		if (css.position === 'sticky' && css.top !== 'auto')
			gap += Math.max(0, pad + parseFloat(css.top) + (child as HTMLElement).offsetHeight);
	}
	const top = box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - gap;
	let room = box.querySelector<HTMLElement>(`:scope > [${ROOM}]`);
	const had = room?.offsetHeight ?? 0;
	const need = Math.max(0, Math.ceil(box.clientHeight - (box.scrollHeight - had - top)));
	if (need && !room) {
		room = document.createElement('div');
		room.setAttribute(ROOM, '');
		room.setAttribute('aria-hidden', 'true');
		room.style.flex = 'none';
		box.append(room);
	}
	if (room) room.style.height = `${need}px`;
	box.scrollTo({ top, behavior: 'smooth' });
}

/**
 * A search with its results under it, on a phone: while a field inside `wrap` is being typed in, it's
 * anchored to the top of what scrolls, so the results show between it and the keyboard. Measured once
 * the keyboard is in (the screen is shorter by it, so no room is ever added for it), again if the screen
 * changes, and after a moment if no keyboard comes (one plugged in). Returns a function that anchors it
 * again (after the results change, say).
 */
export function useTopWhileTyping(wrap: RefObject<HTMLElement | null>) {
	const phone = useMediaQuery(PHONE);
	const [field, setField] = useState<HTMLElement | null>(null);

	useEffect(() => {
		const el = wrap.current;
		if (!phone || !el) return;
		let leave: ReturnType<typeof setTimeout>;
		const focusIn = (e: FocusEvent) => {
			clearTimeout(leave);
			if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) setField(e.target);
		};
		// Long enough for a tap on a result to land first.
		const focusOut = () => {
			leave = setTimeout(() => {
				if (!el.contains(document.activeElement)) setField(null);
			}, 150);
		};
		el.addEventListener('focusin', focusIn);
		el.addEventListener('focusout', focusOut);
		// Already focused (autoFocus): from the start.
		if (el.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement)
			setField(document.activeElement);
		return () => {
			clearTimeout(leave);
			el.removeEventListener('focusin', focusIn);
			el.removeEventListener('focusout', focusOut);
			setField(null);
		};
	}, [phone, wrap]);

	useEffect(() => {
		if (!field) return;
		const up = () => toTop(field);
		const later = setTimeout(up, 600);
		window.addEventListener('keyboardDidShow', up);
		window.visualViewport?.addEventListener('resize', up);
		return () => {
			clearTimeout(later);
			window.removeEventListener('keyboardDidShow', up);
			window.visualViewport?.removeEventListener('resize', up);
			removeRoom(field);
		};
	}, [field]);

	return useCallback(() => {
		if (field) toTop(field);
	}, [field]);
}
