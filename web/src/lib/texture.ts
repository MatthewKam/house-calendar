import { useEffect, useState } from 'react';

/**
 * The texture: a grain over the page and over list items' colors (public/textures/, see-through, so it
 * works on any color, light or dark). Picked in Settings, Look and feel, and kept on the device, like the
 * accent. Cards and bars stay plain, and so does kid mode.
 */
export const TEXTURES = [
	['bark', 'dense sideways grain'],
	['brushed', 'soft sideways streaks'],
	['canvas', 'an even grid of fine dots'],
	['cloud', 'big soft clouds'],
	['flecks', 'scattered short flecks'],
	['linen', 'sideways streaks, like linen'],
	['paper', 'fine speckle, like paper'],
	['stone', 'scratchy speckle, like stone'],
	['canvas-soft', 'a fainter canvas'],
	['linen-soft', 'a fainter linen'],
	['paper-soft', 'a fainter paper'],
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
	for (const name of ['--page-texture', '--item-texture']) {
		if (id) root.setProperty(name, textureUrl(id));
		else root.removeProperty(name);
	}
}

/** Puts this device's texture on the page as the app opens. */
export function useTexture() {
	useEffect(() => apply(load()), []);
}

/** This device's texture ('' for none), and changing it. */
export function useTextureSetting() {
	const [texture, setTexture] = useState(load);
	const set = (next: string) => {
		try {
			if (next) localStorage.setItem(KEY, next);
			else localStorage.removeItem(KEY);
		} catch {
			// Private browsing or storage blocked: just this visit.
		}
		apply(next);
		setTexture(next);
	};
	return [texture, set] as const;
}
