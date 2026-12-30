import type { FastifyInstance, FastifyRequest } from 'fastify';
import Database from 'better-sqlite3';
import { fromStored } from '../accounts.ts';
import { localDay, stageOf } from '../stages.ts';
import type { AccountsDB } from '../accounts.ts';
import type { AdminCount, AdminFound, AdminOverview, AdminUser, HouseholdTag } from '../../shared/admin.ts';
import { CLAUDE_LIMITS } from '../claudeLimit.ts';
import type { ServerOptions, Sessions } from './session.ts';

// The admin page's data (web/src/components/admin): for the one admin, ADMIN_EMAIL, signed in on their own
// account. To anyone else it isn't there at all (404, as for any address that doesn't exist). Households by
// their number only, tagged so real families stand apart from the admin's own, their test accounts
// (OWN_EMAILS), App Review's and the site's demos. The user list (GET /api/admin/users) is apart from the
// overview: the accounts' names and emails, and how many kids each household has, never the kids' names.

/** How far back the charts go. */
const DAYS = 60;
/** How far back "which features get used" goes. */
const USE_DAYS = 30;

const dayOf = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => dayOf(new Date(Date.now() - n * 86_400_000));

export function adminRoutes(app: FastifyInstance, accounts: AccountsDB, x: Sessions, opts: ServerOptions) {
	const admin = opts.admin?.email.trim().toLowerCase();
	const own = new Set((opts.admin?.own ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean));
	const review = opts.review?.email.toLowerCase();

	/** The emails an account signs in with. */
	const emailsOf = (userId: string) =>
		(
			accounts
				.prepare('SELECT email FROM users WHERE id = ? UNION SELECT email FROM identities WHERE user_id = ?')
				.all(userId, userId) as { email: string | null }[]
		)
			.map((r) => r.email?.toLowerCase())
			.filter((e): e is string => !!e);

	/** The admin, on their own account: only then. */
	function isAdmin(req: FastifyRequest) {
		const s = x.sessionOf(req);
		return !!admin && s?.kind === 'user' && !!s.user_id && emailsOf(s.user_id).includes(admin);
	}

	const rank: HouseholdTag[] = ['you', 'test', 'review', 'demo'];
	/** The first of these tags (by rank), or null. */
	const firstTag = (tags: HouseholdTag[]) =>
		tags.filter((t) => t !== null).sort((a, b) => rank.indexOf(a) - rank.indexOf(b))[0] ?? null;
	/** An account's own tag, by its emails, or whether it's a demo's. */
	const userTag = (emails: string[], demo: boolean): HouseholdTag =>
		firstTag([
			...emails.map((e): HouseholdTag => (e === admin ? 'you' : own.has(e) ? 'test' : e === review ? 'review' : null)),
			demo ? 'demo' : null,
		]);

	/** How many kids a household has: its people a birthday or stage makes a child, as the app counts them (most
	 *  have no sign-in of their own, so only the household's own database knows). Read only, and nothing else. */
	function kidsIn(dbFile: string) {
		let db: Database.Database | undefined;
		try {
			db = new Database(fromStored(opts.dataDir, dbFile), { readonly: true, fileMustExist: true });
			const today = localDay();
			return (
				db.prepare('SELECT birthdate, stage FROM members').all() as { birthdate: string | null; stage: string | null }[]
			)
				.map((m) => stageOf(m, today))
				.filter((s) => s !== null && s !== 'adult').length;
		} catch {
			return null;
		} finally {
			db?.close();
		}
	}

	function allHouseholds() {
		const households = accounts
			.prepare('SELECT rowid AS number, id, legacy, db_file, created_at FROM households ORDER BY rowid')
			.all() as { number: number; id: string; legacy: number; db_file: string; created_at: string }[];
		// Kids by the household's own people; those with a kid's sign-in when its database can't be read.
		const signedInKids = new Map(
			(
				accounts
					.prepare(`SELECT household_id, COUNT(*) AS n FROM memberships WHERE role = 'kid' GROUP BY household_id`)
					.all() as { household_id: string; n: number }[]
			).map((k) => [k.household_id, k.n]),
		);
		const kids = new Map(households.map((h) => [h.id, kidsIn(h.db_file) ?? signedInKids.get(h.id) ?? 0]));
		// Each household's guardians' accounts, for its tag.
		const guardians = accounts
			.prepare(
				`SELECT m.household_id, u.id AS user_id, u.demo_until FROM memberships m
				 JOIN users u ON u.id = m.user_id WHERE m.role = 'guardian'`,
			)
			.all() as { household_id: string; user_id: string; demo_until: string | null }[];
		const tags = new Map<string, HouseholdTag>();
		const tagAs = (id: string, tag: HouseholdTag) => tags.set(id, firstTag([tags.get(id) ?? null, tag]));
		for (const h of households) if (h.legacy) tagAs(h.id, 'you');
		for (const g of guardians) tagAs(g.household_id, userTag(emailsOf(g.user_id), !!g.demo_until));
		return { households, tagOf: (id: string) => tags.get(id) ?? null, kidsOf: (id: string) => kids.get(id) ?? 0 };
	}

	function overview(): Omit<AdminOverview, 'health'> {
		const { households, tagOf, kidsOf } = allHouseholds();
		const numberOf = new Map(households.map((h) => [h.id, h.number]));

		const people = accounts
			.prepare('SELECT household_id, role, COUNT(*) AS n FROM memberships GROUP BY household_id, role')
			.all() as { household_id: string; role: 'guardian' | 'kid'; n: number }[];
		const devices = accounts
			.prepare(
				`SELECT household_id, kind, COUNT(*) AS n, MAX(last_seen) AS last FROM sessions
				 WHERE household_id IS NOT NULL GROUP BY household_id, kind`,
			)
			.all() as { household_id: string; kind: 'user' | 'device' | 'wall'; n: number; last: string }[];

		const from = daysAgo(DAYS - 1);
		const usage = accounts
			.prepare('SELECT day, household_id, metric, count FROM usage_daily WHERE day >= ?')
			.all(from) as { day: string; household_id: string; metric: string; count: number }[];
		const days = new Map<string, AdminOverview['days'][number]>();
		const uses = new Map<string, AdminOverview['uses'][number]>();
		const signIns = new Map<string, AdminCount>();
		const opened = new Map<string, AdminCount>();
		const useFrom = daysAgo(USE_DAYS - 1);
		/** One more 30 days' count, by name and household. */
		const tally = (into: Map<string, AdminCount>, name: string, household: number, count: number) => {
			const was = into.get(`${name}\n${household}`);
			if (was) was.count += count;
			else into.set(`${name}\n${household}`, { name, household, count });
		};
		for (const u of usage) {
			const household = numberOf.get(u.household_id);
			if (household === undefined) continue;
			const key = `${u.day}\n${household}`;
			let d = days.get(key);
			if (!d)
				days.set(
					key,
					(d = { day: u.day, household, changes: 0, active: { user: 0, device: 0, wall: 0 }, signIns: 0, opened: 0 }),
				);
			if (u.metric.startsWith('active:')) {
				const kind = u.metric.slice(7) as keyof typeof d.active;
				if (kind in d.active) d.active[kind] = u.count;
			} else if (u.metric.startsWith('signin:')) {
				d.signIns += u.count;
				if (u.day >= useFrom) tally(signIns, u.metric.slice(7), household, u.count);
			} else if (u.metric.startsWith('opened:')) {
				d.opened += u.count;
				if (u.day >= useFrom) tally(opened, u.metric.slice(7), household, u.count);
			} else if (u.metric.startsWith('use:')) {
				d.changes += u.count;
				if (u.day >= useFrom) {
					const route = u.metric.slice(4);
					const k = `${route}\n${household}`;
					const was = uses.get(k);
					if (was) was.count += u.count;
					else uses.set(k, { route, household, count: u.count });
				}
			}
		}

		const ai = accounts
			.prepare(
				`SELECT a.day, h.rowid AS household, a.kind, a.calls, a.uses, a.input_tokens AS inputTokens,
				   a.output_tokens AS outputTokens, a.cost_micros AS costMicros
				 FROM ai_daily a JOIN households h ON h.id = a.household_id WHERE a.day >= ? ORDER BY a.day`,
			)
			.all(from) as AdminOverview['ai'];

		const aiAsks = accounts
			.prepare(
				`SELECT h.rowid AS household, COUNT(*) AS count FROM ai_asks a JOIN households h ON h.id = a.household_id
				 WHERE a.at > ? GROUP BY h.rowid ORDER BY count DESC, h.rowid`,
			)
			.all(new Date(Date.now() - 86_400_000).toISOString()) as AdminOverview['aiAsks'];

		const signUps = (
			accounts
				.prepare(
					`SELECT u.created_at, (SELECT m.household_id FROM memberships m WHERE m.user_id = u.id
					   ORDER BY m.created_at LIMIT 1) AS household_id
					 FROM users u WHERE u.demo_until IS NULL AND u.created_at >= ?`,
				)
				.all(from) as { created_at: string; household_id: string | null }[]
		).map((u) => ({ day: u.created_at.slice(0, 10), tag: u.household_id ? tagOf(u.household_id) : null }));

		const seen = accounts.prepare('SELECT fingerprint, household_id FROM crash_households').all() as {
			fingerprint: string;
			household_id: string;
		}[];
		const crashes = (
			accounts.prepare('SELECT * FROM crashes ORDER BY last_at DESC').all() as {
				fingerprint: string;
				source: 'app' | 'server';
				message: string;
				stack: string | null;
				place: string | null;
				platform: string | null;
				version: string | null;
				device: string | null;
				count: number;
				first_at: string;
				last_at: string;
			}[]
		).map((c) => ({
			id: c.fingerprint,
			source: c.source,
			message: c.message,
			stack: c.stack,
			place: c.place,
			platform: c.platform,
			version: c.version,
			device: c.device,
			count: c.count,
			firstAt: c.first_at,
			lastAt: c.last_at,
			households: seen
				.filter((s) => s.fingerprint === c.fingerprint)
				.map((s) => numberOf.get(s.household_id))
				.filter((n): n is number => n !== undefined),
		}));

		return {
			plansOn: !!opts.plans?.on,
			from,
			to: dayOf(new Date()),
			households: households.map((h) => {
				const count = (role: string) => people.find((p) => p.household_id === h.id && p.role === role)?.n ?? 0;
				const mine = devices.filter((d) => d.household_id === h.id);
				const kind = (k: string) => mine.find((d) => d.kind === k)?.n ?? 0;
				return {
					number: h.number,
					tag: tagOf(h.id),
					premium: opts.plans?.why(h.id) ?? null,
					createdAt: h.created_at,
					guardians: count('guardian'),
					kids: kidsOf(h.id),
					devices: { user: kind('user'), device: kind('device'), wall: kind('wall') },
					lastActive: mine.reduce<string | null>((a, d) => (a && a > d.last ? a : d.last), null),
				};
			}),
			signUps,
			days: [...days.values()],
			uses: [...uses.values()],
			signIns: [...signIns.values()],
			opened: [...opened.values()],
			ai,
			aiAsks,
			aiPerDay: CLAUDE_LIMITS.perDay,
			crashes,
		};
	}

	app.get('/api/admin/overview', async (req, reply): Promise<AdminOverview | undefined> => {
		if (!isAdmin(req)) return reply.code(404).send({ error: 'Not found' });
		reply.header('cache-control', 'no-store');
		return { ...overview(), health: (await opts.health?.snapshot()) ?? null };
	});

	/** Every account, newest first: its name and emails, and the households it's in with how many kids each has. */
	function users(): AdminUser[] {
		const { households, tagOf, kidsOf } = allHouseholds();
		const numberOf = new Map(households.map((h) => [h.id, h.number]));
		const memberships = accounts
			.prepare('SELECT user_id, household_id, role FROM memberships WHERE user_id IS NOT NULL ORDER BY created_at')
			.all() as { user_id: string; household_id: string; role: 'guardian' | 'kid' }[];
		const seen = new Map(
			(
				accounts
					.prepare('SELECT user_id, MAX(last_seen) AS last FROM sessions WHERE user_id IS NOT NULL GROUP BY user_id')
					.all() as { user_id: string; last: string }[]
			).map((r) => [r.user_id, r.last]),
		);
		const rows = accounts
			.prepare('SELECT id, name, demo_until, created_at FROM users ORDER BY created_at DESC')
			.all() as { id: string; name: string; demo_until: string | null; created_at: string }[];
		return rows.map((u) => {
			const emails = emailsOf(u.id);
			const mine = memberships
				.filter((m) => m.user_id === u.id && numberOf.has(m.household_id))
				.map((m) => ({ number: numberOf.get(m.household_id)!, role: m.role, kids: kidsOf(m.household_id) }));
			return {
				name: u.name,
				emails: [...new Set(emails)],
				tag: firstTag([
					userTag(emails, !!u.demo_until),
					...memberships.filter((m) => m.user_id === u.id).map((m) => tagOf(m.household_id)),
				]),
				createdAt: u.created_at,
				lastActive: seen.get(u.id) ?? null,
				households: mine,
			};
		});
	}

	app.get('/api/admin/users', async (req, reply): Promise<{ users: AdminUser[] } | undefined> => {
		if (!isAdmin(req)) return reply.code(404).send({ error: 'Not found' });
		reply.header('cache-control', 'no-store');
		return { users: users() };
	});

	// The households a person is a guardian in, by their email, so the admin can find whose is whose. A POST, so
	// the email isn't in an address or the logs.
	app.post<{ Body: { email: string } }>(
		'/api/admin/find',
		{
			schema: {
				body: {
					type: 'object',
					required: ['email'],
					properties: { email: { type: 'string', minLength: 3, maxLength: 254 } },
				},
			},
		},
		async (req, reply): Promise<AdminFound | undefined> => {
			if (!isAdmin(req)) return reply.code(404).send({ error: 'Not found' });
			reply.header('cache-control', 'no-store');
			const rows = accounts
				.prepare(
					`SELECT DISTINCT h.rowid AS number FROM households h
					 JOIN memberships m ON m.household_id = h.id AND m.role = 'guardian'
					 JOIN users u ON u.id = m.user_id
					 WHERE lower(u.email) = @email
					   OR EXISTS (SELECT 1 FROM identities i WHERE i.user_id = u.id AND lower(i.email) = @email)
					 ORDER BY h.rowid`,
				)
				.all({ email: req.body.email.trim().toLowerCase() }) as { number: number }[];
			return { numbers: rows.map((r) => r.number) };
		},
	);

	// Gives a household Premium, or takes back what was given. Its number could be a newer household's by now
	// (one deleted since the page loaded), so when it started must match too.
	app.post<{ Body: { number: number; createdAt: string; premium: boolean } }>(
		'/api/admin/premium',
		{
			schema: {
				body: {
					type: 'object',
					required: ['number', 'createdAt', 'premium'],
					properties: {
						number: { type: 'integer' },
						createdAt: { type: 'string', maxLength: 40 },
						premium: { type: 'boolean' },
					},
				},
			},
		},
		async (req, reply) => {
			if (!isAdmin(req)) return reply.code(404).send({ error: 'Not found' });
			const { number, createdAt, premium } = req.body;
			const { changes } = accounts
				.prepare('UPDATE households SET premium_given_at = ? WHERE rowid = ? AND created_at = ?')
				.run(premium ? new Date().toISOString() : null, number, createdAt);
			if (!changes) return reply.code(409).send({ error: 'That household has changed. Reload the page.' });
			return { ok: true };
		},
	);
}
