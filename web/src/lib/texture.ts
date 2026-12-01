import { useEffect, useState } from 'react';

/**
 * The texture: a grain over the page, over events and the rows inside cards (list items, tasks, jars,
 * special days), over the nav's picked item, and over buttons filled with the accent. Its pictures
 * (public/textures/) are see-through, so one works on any color, light or dark. Picked in Settings, Look
 * and feel, and kept on the device, like the accent (the wall wears the account holder's: the `texture`
 * setting). Cards, bars, other buttons and kid mode stay plain.
 */
export const TEXTURES = [
	['canvas', 'an even grid of fine dots'],
	['canvas-soft', 'a fainter canvas'],
	['paper', 'fine speckle, like paper'],
	['paper-soft', 'a fainter paper'],
	['stone', 'scratchy speckle, like stone'],
] as const;

/** A texture's name as people see it: "Canvas soft", or None. */
export const textureName = (id: string) => (id ? id[0].toUpperCase() + id.slice(1).replace('-', ' ') : 'None');

/** A texture as a background picture ('' for none). */
export const textureUrl = (id: string) => (id ? `url('/textures/${id}.png')` : 'none');

const KEY = 'sprig:texture';

/** One of the textures, or '' (none) for anything else: a pick that's since been taken away. */
export const textureOf = (id: unknown): string => TEXTURES.find(([t]) => t === id)?.[0] ?? '';

function load() {
	try {
		return textureOf(localStorage.getItem(KEY));
	} catch {
		return '';
	}
}

/** Puts it on the page: the shell (App.module.css) and the lists' items wear these. */
function apply(id: string) {
	const root = document.documentElement.style;
	for (const name of ['--page-texture', '--item-texture', '--button-texture']) {
		if (id) root.setProperty(name, textureUrl(id));
		else root.removeProperty(name);
	}
	const edges = {
		// Round the switches (the cards' color: white, or dark's own), so they stand clear of the grain.
		'--switch-ring': '0 0 0 3px var(--surface)',
		// Round the nav's picked item: the accent, as the bar is the cards' color. Inside it, so nothing clips it.
		'--nav-ring': 'inset 0 0 0 3px var(--accent)',
	};
	for (const [name, edge] of Object.entries(edges)) {
		if (id) root.setProperty(name, edge);
		else root.removeProperty(name);
	}
}

/**
 * Puts this device's texture on the page as the app opens. The wall passes the household's (undefined
 * until it's known): it wears that, and keeps it for next time.
 */
export function useTexture(kid: boolean, household?: unknown) {
	useEffect(() => {
		// Kid mode, its pop-ups too, stays plain.
		if (kid) return apply('');
		if (household === undefined) return apply(load());
		const id = textureOf(household);
		keep(id);
		apply(id);
	}, [kid, household]);
}

function keep(id: string) {
	try {
		if (id) localStorage.setItem(KEY, id);
		else localStorage.removeItem(KEY);
	} catch {
		// Private browsing or storage blocked: just this visit.
	}
}

/** This device's texture ('' for none), and changing it. */
export function useTextureSetting() {
	const [texture, setTexture] = useState(load);
	const set = (next: string) => {
		keep(next);
		apply(next);
		setTexture(next);
	};
	return [texture, set] as const;
}
