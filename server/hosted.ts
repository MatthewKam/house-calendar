import Fastify from 'fastify';
import { logger } from './logging.ts';
import fastifyStatic from '@fastify/static';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { toStored, type AccountsDB, type HouseholdRow } from './accounts.ts';
import type { HouseholdRegistry } from './households.ts';
import { sha } from './auth.ts';
import {
	ALPHABET,
	APP_ORIGINS,
	PARENT_MS,
	later,
	now,
	sessions,
	showCode,
	withoutMediaKey,
	type ServerOptions,
} from './hosted/session.ts';
import { signInRoutes } from './hosted/signIn.ts';
import { passkeyRoutes } from './hosted/passkeys.ts';
import { householdRoutes } from './hosted/household.ts';
import { unlockRoutes } from './hosted/unlock.ts';
import { pinRoutes } from './hosted/pin.ts';
import { childConsentRoutes } from './hosted/childConsent.ts';
import { googleRoutes } from './hosted/google.ts';
import { deleteAccountRoutes } from './hosted/deleteAccount.ts';
import { DEMO_OFF, demoBlocks, demoRoutes } from './hosted/demo.ts';
import { crashRoutes } from './hosted/crashes.ts';
import { purchaseRoutes } from './hosted/purchases.ts';
import { adminRoutes } from './hosted/admin.ts';
import { crashLog, watchServerErrors } from './crashes.ts';
import { watchTiming } from './health.ts';
import { ZONE_HEADER } from '../shared/limits.ts';

/**
 * A Cooking together link's calls: /api/cook/<household>/<secret>, and its /me, /live, /share and photos
 * (cook.ts). Anything else under /api/cook/ isn't one, and needs signing in like the rest.
 */
const COOK_LINK =
	/^\/api\/cook\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{32})(\/(?:me|live|share|images\/[A-Za-z0-9-]{1,64}))?$/;

/**
 * A recipe's read-only link's calls: /api/share/<household>/<secret>, and its /join (with the cooking's
 * code) and photos (recipeShare.ts). Anything else under /api/share/ isn't one.
 */
const SHARE_LINK = /^\/api\/share\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{32})(\/(?:join|images\/[A-Za-z0-9-]{1,64}))?$/;

/** Google calling about a watched calendar (googleWatch.ts): /api/google/notify/<household>. */
const GOOGLE_NOTIFY = /^\/api\/google\/notify\/([0-9a-f-]{36})$/;

/** The front's own calls (signing in, accounts, crash reports, the admin page), which no household answers. */
const FRONT = /^\/api\/(?:(?:account|auth|admin)\/|crash$)/;

// The front of the hosted app. It signs people in (Apple, Google, or a code by email), keeps track
// of households, invites and devices (accounts.ts), and passes every other /api call to the
// household the caller is signed in to, with who they are (auth.ts Viewer).
//
// Ways in:
// - Guardians and older kids sign in with their own account, then create a household or join one
//   with an invite code. A guardian on their own phone can change anything.
// - A younger kid's device joins with a kid code (no account).
// - The wall joins with a wall code, then needs a guardian's PIN to enter.
// - A visitor to the site can try the demo: a made-up family of their own, for a day (hosted/demo.ts).
// A wall or kid's device can be unlocked for parent changes with any guardian's PIN, for 10 minutes
// (each change starts it over).
//
// Its routes are in hosted/: signing in, households and joining, the wall and the parent unlock, guardians'
// PINs, connecting Google Calendar, deleting an account, and the site's demo; hosted/session.ts is who a request's session is, shared by them all.

/**
 * What browsers are told to protect people with, on every answer: https only, never shown inside another site
 * (no tricking taps through a frame), files never guessed to be pages, and scripts only from Sprig and the
 * Apple and Google sign-in buttons (index.html's one inline script by its hash, worked out from the built page).
 */
export function securityHeaders(webDist?: string): Record<string, string> {
	const page =
		webDist && existsSync(join(webDist, 'index.html')) ? readFileSync(join(webDist, 'index.html'), 'utf8') : '';
	const inline = [...page.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
		(m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`,
	);
	const policy = [
		"default-src 'self'",
		`script-src 'self' ${inline.join(' ')} https://accounts.google.com/gsi/client https://appleid.cdn-apple.com`,
		// React sets styles on elements, and Google's button brings its own.
		"style-src 'self' 'unsafe-inline' https://accounts.google.com",
		"img-src 'self' data: blob: https:",
		"font-src 'self' data:",
		"media-src 'self' blob:",
		"connect-src 'self' https://accounts.google.com https://appleid.apple.com",
		'frame-src https://accounts.google.com https://appleid.apple.com',
		"worker-src 'self'",
		"manifest-src 'self'",
		"object-src 'none'",
		"base-uri 'self'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	].join('; ');
	return {
		'content-security-policy': policy,
		'x-content-type-options': 'nosniff',
		'x-frame-options': 'DENY',
		'referrer-policy': 'strict-origin-when-cross-origin',
		'permissions-policy': 'camera=(self), microphone=(self), geolocation=(self), payment=()',
	};
}

function sendJson(res: ServerResponse, code: number, body: unknown) {
	res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
	res.end(JSON.stringify(body));
}

export function buildServer(accounts: AccountsDB, households: HouseholdRegistry, opts: ServerOptions) {
	let rootHandler: ((req: IncomingMessage, res: ServerResponse) => void) | null = null;
	const crashes = opts.crashes ?? crashLog(accounts);
	const app = Fastify({
		logger: opts.logger ?? logger(),
		trustProxy: opts.trustProxy ?? 'loopback',
		serverFactory: (handler) => {
			rootHandler = handler;
			return createServer((req, res) => {
				handle(req, res).catch((err) => {
					app.log.error(err);
					// The address's ids made alike, so the same crash counts as one.
					const route = (req.url ?? '/').split('?')[0].replace(/[0-9a-f-]{36}|[A-Za-z0-9_-]{32,}/g, ':id');
					let householdId: string | null | undefined;
					try {
						householdId = sessionOf(req)?.household_id;
					} catch {
						// The accounts database is what failed: noted without the household.
					}
					crashes.server(err, { method: req.method, route, householdId });
					if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong' });
				});
			});
		},
	});
	watchServerErrors(app, (err, where) => crashes.server(err, where));
	if (opts.health) watchTiming(app, opts.health.timing);
	const x = sessions(accounts, households, opts.onSignIn);
	const protect = securityHeaders(opts.webDist);
	// The test copy of the site (fly.test.toml): its pages say so (app.css shows a strip), and search engines skip it.
	const label = opts.siteLabel && /^[a-z-]{1,20}$/.test(opts.siteLabel) ? opts.siteLabel : null;
	const page = opts.webDist && join(opts.webDist, 'index.html');
	const labelledPage =
		label && page && existsSync(page)
			? readFileSync(page, 'utf8').replace('<html', `<html data-site="${label}"`)
			: null;
	const { sessionOf, contextOf, ownParent, isParent, isHolder, guardiansOf, actorOf, setParentUntil } = x;

	// ---- Passing calls to households ----------------------------------------

	/** Who's asking, for the household (auth.ts), from their sign-in. */
	function viewerOf(s: NonNullable<ReturnType<typeof sessionOf>>, c: NonNullable<ReturnType<typeof contextOf>>) {
		return {
			role: c.role!,
			memberId: c.membership?.member_id ?? null,
			parent: isParent(c),
			holder: isHolder(c),
			guardians: guardiansOf(c.household!.id),
			actor: actorOf(c),
			childConsent: !!c.household!.child_consent_at,
			stillParent: () => {
				if (!ownParent(c)) setParentUntil(s, later(PARENT_MS));
			},
		};
	}

	async function handle(req: IncomingMessage, res: ServerResponse) {
		// The caller's real address, as the host says it (see clientIpHeader): what the one trusted hop believes.
		const real = opts.clientIpHeader && req.headers[opts.clientIpHeader];
		if (typeof real === 'string' && real) req.headers['x-forwarded-for'] = real;
		for (const [name, value] of Object.entries(protect)) res.setHeader(name, value);
		// Reached over https (Fly's proxy says so): only ever over https from now on.
		if (req.headers['x-forwarded-proto'] === 'https')
			res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains');
		// www.sprig-family.com is the same app: send it to sprig-family.com, so sign-ins (cookies) live on one name.
		if (req.headers.host === 'www.sprig-family.com') {
			res.writeHead(301, { location: `https://sprig-family.com${req.url ?? '/'}` });
			return res.end();
		}
		// The phone app is another origin: it may call (with its token, never the cookie), and read the token
		// it's given when it signs in.
		const origin = req.headers.origin;
		if (origin && APP_ORIGINS.includes(origin)) {
			res.setHeader('access-control-allow-origin', origin);
			res.setHeader('vary', 'origin');
			res.setHeader('access-control-expose-headers', 'x-session-token, x-media-key');
			if (req.method === 'OPTIONS') {
				res.writeHead(204, {
					'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE',
					'access-control-allow-headers': `authorization, content-type, ${ZONE_HEADER}`,
					'access-control-max-age': '86400',
				});
				return res.end();
			}
		}
		const path = (req.url ?? '/').split('?')[0];
		if (label) res.setHeader('x-robots-tag', 'noindex, nofollow');
		// The app's page, marked as the test site's (the same page the files would give, with data-site on it).
		if (labelledPage && req.method === 'GET' && /^\/(index\.html|admin|cook\/.*|recipe\/.*)?$/.test(path)) {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' });
			return res.end(labelledPage);
		}
		// Google, saying a watched calendar changed: no sign-in; the household checks the channel and its token.
		// Always answered 200 (straight away, the sync runs after), so Google doesn't keep trying.
		const notify = GOOGLE_NOTIFY.exec(path);
		if (notify && req.method === 'POST') {
			req.resume();
			const h = accounts.prepare('SELECT * FROM households WHERE id = ?').get(notify[1]) as HouseholdRow | undefined;
			const header = (name: string) => {
				const v = req.headers[name];
				return typeof v === 'string' ? v : undefined;
			};
			if (h)
				(await households.get(h)).google?.notified?.(
					header('x-goog-channel-id'),
					header('x-goog-channel-token'),
					header('x-goog-resource-state'),
				);
			res.writeHead(200);
			return res.end();
		}
		// The site's demo doesn't do everything (hosted/demo.ts).
		if (path.startsWith('/api/') && demoBlocks(accounts, req.method ?? 'GET', path, () => sessionOf(req)))
			return sendJson(res, 403, { error: DEMO_OFF, demo: true });
		// The phones' Reminders Shortcut has its own token, for the household from before accounts.
		if (path.startsWith('/api/reminders/phone/')) {
			const legacy = accounts.prepare('SELECT * FROM households WHERE legacy = 1').get() as HouseholdRow | undefined;
			if (!legacy) return sendJson(res, 404, { error: 'Not found' });
			return (await households.get(legacy)).app.routing(req, res);
		}
		// A Cooking together link (cook.ts): works without signing in, and only for its own calls. The
		// address names the household; the household checks the secret. Rebuilt from its parts, so
		// nothing else in the household can be reached this way.
		const cook = COOK_LINK.exec(path);
		if (cook) {
			const h = accounts.prepare('SELECT * FROM households WHERE id = ?').get(cook[1]) as HouseholdRow | undefined;
			if (!h) return sendJson(res, 404, { error: 'This cooking link has ended. Ask for a new one.' });
			// Someone in this family, signed in: shown by their own name and colour.
			const s = sessionOf(req);
			const c = s && contextOf(s);
			req.viewer = s && c?.household?.id === h.id && c.role ? viewerOf(s, c) : undefined;
			const query = (req.url ?? '').slice(path.length);
			req.url = `/api/cook/${cook[2]}${cook[3] ?? ''}${query}`;
			return (await households.get(h)).app.routing(req, res);
		}
		// A recipe's read-only link (recipeShare.ts): the same, for its own calls only.
		const share = SHARE_LINK.exec(path);
		if (share) {
			const h = accounts.prepare('SELECT * FROM households WHERE id = ?').get(share[1]) as HouseholdRow | undefined;
			if (!h) return sendJson(res, 404, { error: 'This recipe link has ended. Ask for a new one.' });
			req.viewer = undefined;
			const query = (req.url ?? '').slice(path.length);
			req.url = `/api/share/${share[2]}${share[3] ?? ''}${query}`;
			return (await households.get(h)).app.routing(req, res);
		}
		if (path.startsWith('/api/') && !FRONT.test(path)) {
			const s = sessionOf(req);
			const c = s && contextOf(s);
			if (!s || !c?.household || !c.role) return sendJson(res, 401, { error: 'Sign in first' });
			if (s.kind === 'wall' && !s.entered) return sendJson(res, 401, { error: "Sign in with a guardian's PIN" });
			accounts
				.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ? AND last_seen < ?')
				.run(now(), s.token_hash, new Date(Date.now() - 60_000).toISOString());
			req.viewer = viewerOf(s, c);
			req.url = withoutMediaKey(req.url ?? '/');
			return (await households.get(c.household)).app.routing(req, res);
		}
		rootHandler!(req, res);
	}

	const { signInUser, googleAppBack } = signInRoutes(app, accounts, x, opts);
	passkeyRoutes(app, accounts, x, opts, signInUser);
	app.get('/api/auth/status', async (req) => x.status(req));
	householdRoutes(app, accounts, x);
	unlockRoutes(app, accounts, x);
	pinRoutes(app, accounts, x, opts);
	childConsentRoutes(app, accounts, x, opts);
	googleRoutes(app, accounts, households, x, opts, googleAppBack);
	deleteAccountRoutes(app, accounts, households, x, opts);
	demoRoutes(app, accounts, households, x, opts);
	crashRoutes(app, x, crashes);
	adminRoutes(app, accounts, x, opts);
	purchaseRoutes(app, x, opts);

	// For the host's health check: up, and the accounts database answers.
	app.get('/health', async () => {
		accounts.prepare('SELECT 1').get();
		return { ok: true };
	});

	// ---- Built UI (production) ---------------------------------------------
	if (opts.webDist && existsSync(opts.webDist)) {
		app.register(fastifyStatic, { root: opts.webDist });
		// A Cooking together link opens the app, which shows the cooking page for it (main.tsx).
		app.get('/cook/*', (_req, reply) => reply.sendFile('index.html'));
		// A recipe's read-only link opens the app too, which shows the recipe for it (main.tsx).
		app.get('/recipe/*', (_req, reply) => reply.sendFile('index.html'));
		// The admin page (components/admin): the app shows it, or nothing, for whoever's signed in.
		app.get('/admin', (_req, reply) => reply.sendFile('index.html'));
		// The plain pages the App Store links to (web/public/pages/), at short addresses.
		for (const page of ['privacy', 'support'])
			app.get(`/${page}`, (_req, reply) => reply.sendFile(`pages/${page}.html`));
	}

	return {
		app,
		handle,
		crashes,
		close: async () => {
			await app.close();
			await households.closeAll();
		},
	};
}

/**
 * The household from before accounts (data/calendar.db) becomes the first household. Until a
 * guardian claims it, each start logs a code to claim it with: sign in, then join with the code.
 */
export function adoptLegacy(
	accounts: AccountsDB,
	dataDir: string,
	dbFile: string,
	photosDir: string,
	log: (msg: string) => void,
) {
	let h = accounts.prepare('SELECT * FROM households WHERE legacy = 1').get() as HouseholdRow | undefined;
	if (!h) {
		if (!existsSync(dbFile)) return;
		accounts
			.prepare('INSERT INTO households (id, name, db_file, photos_dir, legacy) VALUES (?, ?, ?, ?, 1)')
			.run(randomUUID(), 'Home', toStored(dataDir, dbFile), toStored(dataDir, photosDir));
		h = accounts.prepare('SELECT * FROM households WHERE legacy = 1').get() as HouseholdRow;
	}
	if (accounts.prepare(`SELECT 1 FROM memberships WHERE household_id = ? AND role = 'guardian'`).get(h.id)) return;
	const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
	accounts.transaction(() => {
		accounts.prepare('DELETE FROM invites WHERE household_id = ? AND member_id IS NULL AND new_name IS NULL').run(h.id);
		accounts
			.prepare(`INSERT INTO invites (code_hash, household_id, kind, expires_at) VALUES (?, ?, 'guardian', ?)`)
			.run(sha(code), h.id, later(30 * 86_400_000));
	})();
	log(`Claim your household: sign in, tap "Join with a code" and enter ${showCode(code)}`);
}
