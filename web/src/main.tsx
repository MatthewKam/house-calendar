import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { MutationCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import App from './App';
import AuthGate from './components/account/AuthGate';
import ErrorBoundary from './components/ui/ErrorBoundary';
import { lazyPage } from './lib/lazyPage';
import './styles/app.css';
import { guardTouch } from './lib/touchGuard';
import { phoneShareHere } from './lib/phoneOwner';
import { keys, LISTS, REMINDER_LINKS } from './lib/queries';
import { api, problemText } from './lib/api';
import {
	isApp,
	followReminders,
	linksInSheet,
	openTappedAlerts,
	loadSession,
	retrySessionInView,
	syncPhoneCalendars,
	syncPhoneReminders,
} from './lib/native';
import SharedRecipe, { OldCookLink } from './components/recipes/SharedRecipe';
import { watchCrashes } from './lib/crashes';
import { feel } from './lib/haptics';

const queryClient = new QueryClient({
	// Edits show straight away and save in the background; if a save fails, the screen goes back and
	// the app says so (App.tsx shows the message).
	mutationCache: new MutationCache({
		onError: (err, _vars, _ctx, mutation) => {
			// Signed out shows the PIN screen; some edits show their own error (e.g. a wrong PIN in a dialog).
			if (/Sign in/.test(err.message) || mutation.meta?.inline) return;
			// Refused because this device is locked (it timed out, say): show it as locked again.
			if (/^Locked/.test(err.message)) void queryClient.invalidateQueries({ queryKey: keys.auth });
			feel('warn');
			window.dispatchEvent(new CustomEvent('household:save-failed', { detail: problemText(err) }));
		},
	}),
	// Refresh when the app comes back into view: a phone pauses it (and its refresh timers) in the
	// background, so without this it would show what it had before (e.g. stars ticked meanwhile).
	defaultOptions: { queries: { retry: 2, refetchOnWindowFocus: true } },
});

// In landscape, iOS gives the same notch room to both sides of the screen; mark which side the notch
// is really on (by which way the phone is turned), so the other side can use its space.
function markNotch() {
	// 90: turned left, so the notch (at the top of the phone) is on the left. Older iPhones say -90 for 270.
	const angle = screen.orientation?.angle ?? Number((window as { orientation?: number }).orientation ?? 0);
	const side = angle === 90 ? 'left' : angle === 270 || angle === -90 ? 'right' : '';
	if (side) document.documentElement.dataset.notch = side;
	else delete document.documentElement.dataset.notch;
}
markNotch();
screen.orientation?.addEventListener('change', markNotch);
window.addEventListener('resize', markNotch);

// Lets the installed app open offline and start fast. Only in the built app: in development it
// would keep serving old files.
// Not in the phone app: its files are already on the phone.
if (import.meta.env.PROD && !isApp && 'serviceWorker' in navigator) {
	window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

// Buttons press reliably on touch screens (no stray text selection or long-press menus).
guardTouch();
// Crashes are reported, so they can be fixed (lib/crashes.ts).
watchCrashes();

// The phone app reads its kept sign-in first (on the web there's nothing to wait for).
await loadSession();
// Started in the background with the phone locked: the sign-in is read again once Sprig is opened.
retrySessionInView();
linksInSheet();
// Tapping an alert, even one that opened the app, opens what it's about.
openTappedAlerts();
// The phone's shared calendars, and its linked Reminders lists, go to the family each time Sprig opens or comes back into view.
const sendFromPhone = () => {
	// Only while they're still for whoever is signed in (lib/phoneOwner.ts).
	void phoneShareHere()
		.then((here) => here && syncPhoneCalendars())
		.catch(() => {});
	void syncPhoneReminders().catch(() => {});
};
// What came from Reminders shows straight away.
followReminders(() => {
	void queryClient.invalidateQueries({ queryKey: LISTS });
	void queryClient.invalidateQueries({ queryKey: REMINDER_LINKS });
});
sendFromPhone();
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sendFromPhone());

// A Cooking together link from before the codes (server/cook.ts): it goes on to the recipe's read-only link.
const cookPage = /^\/cook\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{32})\/?$/.exec(location.pathname);
// A recipe's read-only link (server/recipeShare.ts): the same, the recipe to read (and cook along with a code).
const recipePage = /^\/recipe\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{32})\/?$/.exec(location.pathname);

// The admin page (components/admin), at /admin: its own page, loaded only there. The server answers it only
// for the admin; anyone else sees "Nothing here".
const adminPage = location.pathname === '/admin';
const AdminPage = lazyPage(() => import('./components/admin/AdminPage'));

// Google and iCloud are read again each time Sprig opens or comes back into view, so a change made in
// their own apps shows straight away rather than at the next 5-minute pass (the server keeps it to one
// every 30 seconds). Not on a Cooking together page or a recipe's link, which have no sign-in.
const syncAccounts = () =>
	void api.syncNow().then(
		() => {
			void queryClient.invalidateQueries({ queryKey: keys.events });
			void queryClient.invalidateQueries({ queryKey: keys.calendars });
			void queryClient.invalidateQueries({ queryKey: keys.sync });
		},
		() => {},
	);
if (!cookPage && !recipePage && !adminPage) {
	syncAccounts();
	document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncAccounts());
}
// The design page (components/design): every shared name and component, at /design. Only while
// developing: the built app (the site, the phone app) doesn't have it.
const DesignPage = import.meta.env.DEV ? lazy(() => import('./components/design/DesignPage')) : null;
const designPage = DesignPage && location.pathname === '/design';
// Every texture on every colour, and as whole pages, to pick between them.
const TexturesPage = import.meta.env.DEV ? lazy(() => import('./components/design/TexturesPage')) : null;
const texturesPage = TexturesPage && location.pathname === '/design/textures';

createRoot(document.getElementById('app')!).render(
	<StrictMode>
		<QueryClientProvider client={queryClient}>
			{/* The last resort: anything that breaks and isn't caught nearer shows a message with Reload. */}
			<ErrorBoundary what="Sprig" kind="app">
				{texturesPage ? (
					<Suspense fallback={null}>
						<TexturesPage />
					</Suspense>
				) : designPage ? (
					<Suspense fallback={null}>
						<DesignPage />
					</Suspense>
				) : adminPage ? (
					<Suspense fallback={null}>
						<AdminPage />
					</Suspense>
				) : cookPage ? (
					<OldCookLink household={cookPage[1]} secret={cookPage[2]} />
				) : recipePage ? (
					<SharedRecipe household={recipePage[1]} secret={recipePage[2]} />
				) : (
					<AuthGate>
						<App />
					</AuthGate>
				)}
			</ErrorBoundary>
		</QueryClientProvider>
	</StrictMode>,
);
