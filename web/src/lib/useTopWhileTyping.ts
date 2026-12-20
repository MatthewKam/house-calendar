import { useCallback, useEffect, useState, type RefObject } from 'react';
import { PHONE, useMediaQuery } from './useMediaQuery';

/** The nearest box around `el` that scrolls. */
function scroller(el: HTMLElement) {
	let box = el.parentElement;
	while (box && !/(auto|scroll)/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
	return box;
}

/** A shared size (app.css), in pixels. */
function space(el: HTMLElement, name: string) {
	const value = getComputedStyle(el).getPropertyValue(name).trim();
	const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
	return value.endsWith('rem') ? parseFloat(value) * rem : parseFloat(value) || 0;
}

/**
 * Moves `el` up to the top of the nearest box that scrolls, with a little padding and below a header
 * pinned there (a sheet's title and ✕), the rest following under it; near the end, as far up as it goes
 * (no room is added). Only that box moves (scrollIntoView would move the page and its header too).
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
	box.scrollTo({ top, behavior: 'smooth' });
}

/**
 * A search with its results under it, on a phone: while a field inside `wrap` is being typed in, it's
 * anchored to the top of what scrolls (or as far up as it goes), so the results show between it and the
 * keyboard. Once tapped, and again once the keyboard is in (the screen is shorter by it), again if the screen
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
		// iOS slides the page up the moment the keyboard comes: put it straight back, so the header
		// doesn't flash away.
		const stay = () => {
			if (window.scrollY || document.documentElement.scrollTop) {
				window.scrollTo(0, 0);
				document.documentElement.scrollTop = 0;
			}
		};
		const first = requestAnimationFrame(up);
		const later = setTimeout(up, 600);
		window.addEventListener('scroll', stay);
		window.addEventListener('keyboardDidShow', up);
		window.visualViewport?.addEventListener('resize', up);
		return () => {
			cancelAnimationFrame(first);
			clearTimeout(later);
			window.removeEventListener('scroll', stay);
			window.removeEventListener('keyboardDidShow', up);
			window.visualViewport?.removeEventListener('resize', up);
		};
	}, [field]);

	return useCallback(() => {
		if (field) toTop(field);
	}, [field]);
}
