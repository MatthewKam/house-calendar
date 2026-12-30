import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { AccountsDB } from '../accounts.ts';
import type { Identity } from '../identity.ts';
import { hashPin, pinMatches } from '../auth.ts';
import {
	CODE_MS,
	COOKIE,
	MAX_TRIES,
	later,
	limiter,
	now,
	windowLimit,
	type ServerOptions,
	type Sessions,
} from './session.ts';

// Signing in: with Apple or Google, or a code by email; and signing out.

/** The ways someone signs in, as the usage log counts them. */
export type SignInWay = 'google' | 'apple' | 'email' | 'passkey';

export function signInRoutes(
	app: FastifyInstance,
	accounts: AccountsDB,
	{ started, sessionOf, startSession, status, needUser }: Sessions,
	opts: ServerOptions,
) {
	const HOUR = 60 * 60_000;
	const codesPerEmail = windowLimit(5, HOUR);
	const codesPerDevice = windowLimit(10, HOUR);
	const wrongCodes = limiter();

	/** The user for an identity: the same one as last time, or one with the same verified email, or new. */
	function userFor(provider: 'google' | 'apple' | 'email', id: Identity) {
		const known = accounts
			.prepare('SELECT user_id FROM identities WHERE provider = ? AND subject = ?')
			.get(provider, id.subject) as { user_id: string } | undefined;
		if (known) return known.user_id;
		return accounts.transaction(() => {
			let userId = id.email
				? (accounts.prepare('SELECT id FROM users WHERE email = ?').get(id.email) as { id: string } | undefined)?.id
				: undefined;
			if (!userId) {
				userId = randomUUID();
				accounts
					.prepare('INSERT INTO users (id, name, email) VALUES (?, ?, ?)')
					.run(userId, id.name?.trim() || id.email?.split('@')[0] || 'New user', id.email);
			}
			accounts
				.prepare('INSERT INTO identities (provider, subject, user_id, email) VALUES (?, ?, ?, ?)')
				.run(provider, id.subject, userId, id.email);
			return userId;
		})();
	}

	/** Signs this device in as the user, in their most recent household (if any). */
	function signInUser(req: FastifyRequest, reply: FastifyReply, userId: string, how: SignInWay) {
		const h = accounts
			.prepare('SELECT household_id FROM memberships WHERE user_id = ? ORDER BY created_at DESC')
			.get(userId) as { household_id: string } | undefined;
		startSession(req, reply, { kind: 'user', user_id: userId, household_id: h?.household_id ?? null }, how);
		return status(req);
	}

	app.get('/api/account/config', async () => ({
		google: opts.google?.clientId ?? null,
		// Sprig's own Google button (it needs the code swapped here); else Google's ready-made one.
		googleButton: !!opts.google?.signInCode,
		apple: opts.apple?.clientId ?? null,
		email: !!opts.sendCode,
		// Signing in with a passkey (hosted/passkeys.ts).
		passkeys: !!opts.passkeys,
		// The site's demo (hosted/demo.ts).
		demo: true,
	}));

	app.post<{ Params: { provider: 'google' | 'apple' }; Body: { idToken: string; name?: string } }>(
		'/api/account/signin/:provider',
		{
			schema: {
				params: { type: 'object', properties: { provider: { type: 'string', enum: ['google', 'apple'] } } },
				body: {
					type: 'object',
					required: ['idToken'],
					additionalProperties: false,
					properties: {
						idToken: { type: 'string', minLength: 10, maxLength: 8192 },
						name: { type: 'string', maxLength: 80 },
					},
				},
			},
		},
		async (req, reply) => {
			const provider = opts[req.params.provider];
			if (!provider) return reply.code(400).send({ error: 'That way of signing in is off' });
			let id: Identity;
			try {
				id = await provider.verify(req.body.idToken);
			} catch (err) {
				req.log.warn({ err }, 'sign-in token refused');
				return reply.code(401).send({ error: 'That sign-in didn’t work. Try again.' });
			}
			// Apple sends the name to the page only on the first sign-in.
			if (!id.name && req.body.name) id = { ...id, name: req.body.name };
			return signInUser(req, reply, userFor(req.params.provider, id), req.params.provider);
		},
	);

	// Sprig's own Google button: Google's sign-in window gave the page a one-time code.
	app.post<{ Body: { code: string } }>(
		'/api/account/signin/google/code',
		{
			schema: {
				body: {
					type: 'object',
					required: ['code'],
					additionalProperties: false,
					properties: { code: { type: 'string', minLength: 10, maxLength: 2048 } },
				},
			},
		},
		async (req, reply) => {
			const google = opts.google;
			if (!google?.signInCode) return reply.code(400).send({ error: 'That way of signing in is off' });
			let id: Identity;
			try {
				id = await google.verify(await google.signInCode(req.body.code));
			} catch (err) {
				req.log.warn({ err }, 'Google sign-in code refused');
				return reply.code(401).send({ error: 'That sign-in didn’t work. Try again.' });
			}
			return signInUser(req, reply, userFor('google', id), 'google');
		},
	);

	app.post<{ Body: { email: string } }>(
		'/api/account/email/start',
		{
			schema: {
				body: {
					type: 'object',
					required: ['email'],
					additionalProperties: false,
					properties: { email: { type: 'string', pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$', maxLength: 200 } },
				},
			},
		},
		async (req, reply) => {
			if (!opts.sendCode) return reply.code(400).send({ error: 'Email sign-in is off' });
			const email = req.body.email.trim().toLowerCase();
			// A few codes an hour per address and per device: no flooding someone's inbox, or ours.
			if (!codesPerEmail.take(email) || !codesPerDevice.take(req.ip)) {
				return reply.code(429).send({ error: 'Too many codes asked for. Try again in a while.' });
			}
			const last = accounts.prepare('SELECT sent_at FROM email_codes WHERE email = ?').get(email) as
				{ sent_at: string } | undefined;
			if (last && last.sent_at > new Date(Date.now() - 30_000).toISOString()) {
				return reply.code(429).send({ error: 'A code was just sent. Wait a moment before asking for another.' });
			}
			const review = opts.review?.email === email;
			const code = review ? opts.review!.code : String(randomInt(0, 1_000_000)).padStart(6, '0');
			accounts
				.prepare(
					`INSERT INTO email_codes (email, code_hash, sent_at, expires_at, tries) VALUES (?, ?, ?, ?, 0)
      ON CONFLICT (email) DO UPDATE SET code_hash = excluded.code_hash, sent_at = excluded.sent_at, expires_at = excluded.expires_at, tries = 0`,
				)
				.run(email, hashPin(code), now(), later(CODE_MS));
			if (!review) await opts.sendCode(email, code);
			return { sent: true };
		},
	);

	app.post<{ Body: { email: string; code: string } }>(
		'/api/account/email/verify',
		{
			schema: {
				body: {
					type: 'object',
					required: ['email', 'code'],
					additionalProperties: false,
					properties: { email: { type: 'string', maxLength: 200 }, code: { type: 'string', maxLength: 12 } },
				},
			},
		},
		async (req, reply) => {
			// Wrong codes from one device lock it a while, whichever addresses it tries (App Review's fixed
			// code too, whose tries would otherwise start over with each code asked for).
			const blocked = wrongCodes.blocked(req.ip);
			if (blocked) return reply.code(429).send({ error: blocked });
			const email = req.body.email.trim().toLowerCase();
			const row = accounts.prepare('SELECT * FROM email_codes WHERE email = ?').get(email) as
				{ code_hash: string; expires_at: string; tries: number } | undefined;
			if (!row || row.expires_at < now() || row.tries >= MAX_TRIES)
				return reply.code(401).send({ error: 'That code has expired. Ask for a new one.' });
			if (!pinMatches(req.body.code.replace(/\D/g, ''), row.code_hash)) {
				accounts.prepare('UPDATE email_codes SET tries = tries + 1 WHERE email = ?').run(email);
				wrongCodes.wrong(req.ip);
				return reply.code(401).send({ error: 'Wrong code' });
			}
			accounts.prepare('DELETE FROM email_codes WHERE email = ?').run(email);
			return signInUser(req, reply, userFor('email', { subject: email, email, name: null }), 'email');
		},
	);

	app.post('/api/account/signout', async (req, reply) => {
		const s = sessionOf(req);
		if (s) accounts.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.token_hash);
		started.delete(req.raw);
		reply.header('set-cookie', `${COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax`);
		return reply.code(204).send();
	});

	// The app's tour: seen (finished or skipped), so it doesn't start again on their next device. Settings
	// plays it again without this.
	app.put<{ Body: { seen: boolean } }>(
		'/api/account/tour',
		{
			schema: {
				body: {
					type: 'object',
					required: ['seen'],
					additionalProperties: false,
					properties: { seen: { type: 'boolean' } },
				},
			},
		},
		async (req, reply) => {
			const s = needUser(req, reply);
			if (!s) return;
			accounts
				.prepare(
					`UPDATE users SET tour_seen_at = ${req.body.seen ? "strftime('%Y-%m-%dT%H:%M:%fZ','now')" : 'NULL'} WHERE id = ?`,
				)
				.run(s.user_id);
			return reply.code(204).send();
		},
	);

	// ---- Google in the phone app ----------------------------------------------------------------------
	// Google's sign-in window is for websites: inside the app (its pages aren't on an https address) Google
	// refuses it. So the app opens Google in a Safari sheet over Sprig, which comes back to the server's
	// callback for Google (hosted/google.ts, Google already knows it), and ends on a page saying to tap Done.
	// The app, meanwhile, asks now and then with a secret only it has, and is signed in once Google is done.
	const APP_MS = 10 * 60_000;
	const appSignIns = new Map<string, { secret: string; at: number; userId?: string; problem?: string }>();
	const tidy = () => {
		for (const [k, v] of appSignIns) if (v.at < Date.now() - APP_MS) appSignIns.delete(k);
	};
	const backUrl = (req: FastifyRequest) =>
		`${opts.publicUrl ?? `${req.protocol}://${req.host}`}/api/account/google/callback`;

	app.post('/api/account/signin/google/app', async (req, reply) => {
		const google = opts.google;
		if (!google?.signInCode) return reply.code(400).send({ error: 'That way of signing in is off' });
		tidy();
		const flow = randomBytes(18).toString('base64url');
		const secret = randomBytes(24).toString('base64url');
		appSignIns.set(flow, { secret, at: Date.now() });
		const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
			client_id: google.clientId,
			redirect_uri: backUrl(req),
			response_type: 'code',
			scope: 'openid email profile',
			state: `${APP_STATE}${flow}`,
			prompt: 'select_account',
		})}`;
		return { url, flow, secret };
	});

	app.post<{ Body: { flow: string; secret: string } }>(
		'/api/account/signin/google/app/claim',
		{
			schema: {
				body: {
					type: 'object',
					required: ['flow', 'secret'],
					additionalProperties: false,
					properties: { flow: { type: 'string', maxLength: 100 }, secret: { type: 'string', maxLength: 100 } },
				},
			},
		},
		async (req, reply) => {
			const pending = appSignIns.get(req.body.flow);
			const a = Buffer.from(pending?.secret ?? '');
			const b = Buffer.from(req.body.secret);
			if (!pending || pending.at < Date.now() - APP_MS || a.length !== b.length || !timingSafeEqual(a, b))
				return reply.code(404).send({ error: 'That took too long. Try again.' });
			if (pending.problem) {
				appSignIns.delete(req.body.flow);
				return reply.code(401).send({ error: pending.problem });
			}
			if (!pending.userId) return { waiting: true };
			appSignIns.delete(req.body.flow);
			return signInUser(req, reply, pending.userId, 'google');
		},
	);

	/** Google back in the app's Safari sheet (state `signin.<flow>`): the page the sheet ends on. */
	async function googleAppBack(
		req: FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>,
	) {
		const flow = req.query.state!.slice(APP_STATE.length);
		const pending = appSignIns.get(flow);
		if (!pending || pending.at < Date.now() - APP_MS) return appSheetPage(false, 'That took too long. Try again.');
		if (req.query.error || !req.query.code) {
			pending.problem = req.query.error === 'access_denied' ? 'Not signed in' : 'Google said no. Try again.';
			return appSheetPage(false, pending.problem);
		}
		try {
			const google = opts.google!;
			const id = await google.verify(await google.signInCode!(req.query.code, backUrl(req)));
			pending.userId = userFor('google', id);
			return appSheetPage(true);
		} catch (err) {
			req.log.warn({ err }, 'Google sign-in in the app refused');
			pending.problem = 'That sign-in didn’t work. Try again.';
			return appSheetPage(false, pending.problem);
		}
	}

	return { signInUser, googleAppBack };
}

/** Google's state for a sign-in from the app's Safari sheet; anything else is connecting a calendar. */
export const APP_STATE = 'signin.';

const appSheetPage = (ok: boolean, problem = '') => `<!doctype html>
<html lang="en">
	<head>
		<meta charset="UTF-8" />
		<meta name="viewport" content="width=device-width, initial-scale=1" />
		<title>Sign in · Sprig</title>
		<link rel="stylesheet" href="/pages/pages.css" />
	</head>
	<body>
		<main>
			<h1>${ok ? 'Signed in' : 'Not signed in'}</h1>
			${ok ? '' : `<p>${problem.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`)}</p>`}
			<p>Tap <strong>Done</strong> to go back to Sprig.</p>
		</main>
	</body>
</html>
`;
