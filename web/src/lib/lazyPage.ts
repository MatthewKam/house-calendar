import { lazy, type ComponentType } from 'react';

// Parts of the app loaded when first opened. A deploy replaces the built files, so a tab left open from before
// one asks for a part the server no longer has ("Failed to fetch dynamically imported module"). It then loads
// the new version, on the page being opened, instead of saying that page broke.

/** The app's own built file that a page starts from (/assets/index-….js), or null (while developing). */
export const startFile = (html: string) => /\/assets\/index-[\w-]+\.js/.exec(html)?.[0] ?? null;

/** Whether the server has a different version of the app from the one open. Offline, or not known: no. */
async function newerVersion() {
	const ours = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]');
	const mine = startFile(ours?.getAttribute('src') ?? '');
	if (!mine) return false;
	try {
		const res = await fetch('/', { cache: 'no-store' });
		const theirs = res.ok ? startFile(await res.text()) : null;
		return theirs !== null && theirs !== mine;
	} catch {
		return false;
	}
}

/** React's lazy, for a part of the app: if it can't be loaded because this tab is out of date, it reloads. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any component, as React's own lazy takes
export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
	return lazy(() =>
		load().catch(async (err: unknown) => {
			// Once reloaded it's the server's version, so this can't go round and round.
			if (!(await newerVersion())) throw err;
			location.reload();
			// Nothing to show (or say) while the new version loads.
			return new Promise<never>(() => {});
		}),
	);
}
