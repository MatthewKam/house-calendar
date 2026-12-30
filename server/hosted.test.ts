import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import inject from 'light-my-request';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openDb } from './db.ts';
import { buildApp } from './app.ts';
import { openAccounts, type AccountsDB } from './accounts.ts';
import { plans } from './plans.ts';
import { AppleBusy, purchases, type Told } from './purchases.ts';
import { aiLog } from './aiLog.ts';
import { householdRegistry } from './households.ts';
import { adoptLegacy, buildServer } from './hosted.ts';
import { oneHop } from './hosted/session.ts';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';

// Accounts, households and the guardian PIN, through the front server.
let dir: string;
let accounts: AccountsDB;
let server: ReturnType<typeof buildServer>;
let plan: ReturnType<typeof plans>;
/** What Apple's signature check answers with, by what was signed. */
const signedByApple = new Map<string, Told>();
const codes = new Map<string, string>();
/** Sign-ins the usage log was told of: household and way. */
let signedIn: [string, string][] = [];
const connected: { memberId: string | null; account: string; refreshToken: string }[] = [];
/** Google's calls about watched calendars, as each household heard them. */
const notified: { household: string; channel?: string; token?: string; state?: string }[] = [];

const event = {
	title: 'Dentist',
	allDay: false,
	start: '2099-01-01T10:00:00.000Z',
	end: '2099-01-01T11:00:00.000Z',
	memberIds: [],
};

/** A device: keeps its cookie between calls, like a browser. */
function device() {
	let cookie = '';
	const call = async (method: string, url: string, payload?: object) => {
		const res = await inject(server.handle, {
			method: method as 'GET',
			url,
			payload,
			headers: cookie ? { cookie } : {},
		});
		const set = res.headers['set-cookie'];
		if (set) cookie = String(set).split(';')[0];
		return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
	};
	return {
		get: (url: string) => call('GET', url),
		raw: (url: string) => inject(server.handle, { url, headers: cookie ? { cookie } : {} }),
		post: (url: string, payload: object = {}) => call('POST', url, payload),
		put: (url: string, payload: object) => call('PUT', url, payload),
		patch: (url: string, payload: object) => call('PATCH', url, payload),
		del: (url: string) => call('DELETE', url),
		async signIn(email: string) {
			await call('POST', '/api/account/email/start', { email });
			return call('POST', '/api/account/email/verify', { email, code: codes.get(email)! });
		},
	};
}

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), 'household-'));
	accounts = openAccounts(':memory:');
	const kept = purchases(accounts);
	signedByApple.clear();
	const believe = async (signed: string) => {
		if (signed.startsWith('busy')) throw new AppleBusy('busy');
		const told = signedByApple.get(signed);
		if (!told) throw new Error('not signed by Apple');
		return told;
	};
	plan = plans(accounts, {
		on: true,
		adminEmail: ' Alex@Example.com',
		usesThisMonth: aiLog(accounts).usesThisMonth,
		subscription: kept.of,
	});
	const households = householdRegistry((h) => {
		const db = openDb(resolve(dir, h.db_file));
		const app = buildApp(db, { push: { publicKey: 'key', send: async () => {} } });
		return {
			app,
			db,
			google: {
				connect: (c) => void connected.push(c),
				notified: (channel, token, state) => (notified.push({ household: h.id, channel, token, state }), true),
			},
			close: async () => {
				await app.close();
				db.close();
			},
		};
	});
	signedIn = [];
	server = buildServer(accounts, households, {
		dataDir: dir,
		logger: false,
		onSignIn: (household, how) => void signedIn.push([household, how]),
		sendCode: async (email, code) => void codes.set(email, code),
		review: { email: 'review@sprig-family.com', code: '246810' },
		plans: plan,
		purchases: { kept, apple: { transaction: async (t) => (await believe(t)).transaction!, notification: believe } },
		admin: { email: 'Alex@Example.com', own: ['tester@example.com'] },
		passkeys: { rpID: 'sprig.test', origins: ['https://sprig.test'] },
		googleCalendar: {
			authUrl: (redirect, state, hint) =>
				`https://google.test/auth?${new URLSearchParams({ redirect, state, hint: hint ?? '' })}`,
			exchange: async (code, redirect) => ({
				refreshToken: `refresh-${code}`,
				account: redirect.endsWith('/api/account/google/callback') ? 'alex@gmail.com' : '?',
			}),
			accessToken: async () => ({ token: 't', expiresAt: 0 }),
			revoke: async () => {},
		},
		google: {
			clientId: 'web',
			verify: async (t) => ({ subject: `g-${t}`, email: `${t.split('.')[0]}@gmail.com`, name: 'Pat Google' }),
			// Google swaps the sign-in window's code for the token its ready-made button would give.
			signInCode: async (code) => {
				if (code !== 'pat-code-from-google') throw new Error('invalid_grant');
				return 'pat.fake-token';
			},
		},
	});
	await server.app.ready();
});
afterEach(async () => {
	await server.close();
	rmSync(dir, { recursive: true, force: true });
});

/** A guardian with a household. */
async function guardian() {
	const phone = device();
	await phone.signIn('alex@example.com');
	const made = await phone.post('/api/account/households', { name: 'The Kims', yourName: 'Alex' });
	expect(made.status).toBe(201);
	await consent(phone);
	return phone;
}

/** A guardian gives consent for the household's children, with the code emailed to them. */
async function consent(phone: ReturnType<typeof device>, email = 'alex@example.com') {
	expect((await phone.post('/api/account/child-consent/start', {})).status).toBe(200);
	const done = await phone.post('/api/account/child-consent/verify', { code: codes.get(email)! });
	expect(done.body.household.childConsent).toBe(true);
}

describe('the web address', () => {
	it('sends www.sprig-family.com to sprig-family.com, API calls too', async () => {
		for (const url of ['/', '/api/members?x=1']) {
			const res = await inject(server.handle, { url, headers: { host: 'www.sprig-family.com' } });
			expect(res.statusCode).toBe(301);
			expect(res.headers.location).toBe(`https://sprig-family.com${url}`);
		}
		const res = await inject(server.handle, { url: '/health', headers: { host: 'sprig-family.com' } });
		expect(res.statusCode).toBe(200);
	});

	it('serves the privacy and support pages at short addresses', async () => {
		const web = buildServer(
			accounts,
			householdRegistry(() => ({}) as never),
			{
				dataDir: dir,
				logger: false,
				webDist: resolve(import.meta.dirname, '../web/public'),
			},
		);
		await web.app.ready();
		for (const [url, title] of [
			['/privacy', 'Privacy · Sprig'],
			['/support', 'Support · Sprig'],
		]) {
			const res = await inject(web.handle, { url });
			expect(res.statusCode).toBe(200);
			expect(res.body).toContain(`<title>${title}</title>`);
		}
		await web.close();
	});

	it('opens the app for a Cooking together link', async () => {
		const dist = join(dir, 'dist');
		mkdirSync(dist);
		writeFileSync(join(dist, 'index.html'), '<title>Sprig</title>');
		const web = buildServer(
			accounts,
			householdRegistry(() => ({}) as never),
			{
				dataDir: dir,
				logger: false,
				webDist: dist,
			},
		);
		await web.app.ready();
		const res = await inject(web.handle, {
			url: `/cook/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/${'x'.repeat(32)}`,
		});
		expect(res.statusCode).toBe(200);
		expect(res.body).toContain('<title>Sprig</title>');
		const recipePage = await inject(web.handle, {
			url: `/recipe/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/${'x'.repeat(32)}`,
		});
		expect(recipePage.statusCode).toBe(200);
		expect(recipePage.body).toContain('<title>Sprig</title>');
		await web.close();
	});
});

describe("a guardian's consent for their children", () => {
	it('is asked before a child is added, by an emailed code, and taking it back signs the children out', async () => {
		const alex = device();
		await alex.signIn('alex@example.com');
		await alex.post('/api/account/households', { name: 'The Kims', yourName: 'Alex' });
		expect((await alex.get('/api/auth/status')).body.household.childConsent).toBe(false);
		// No child yet: a kid's code, or a birthday that makes someone a child, waits for consent.
		const sam = (await alex.post('/api/members', { name: 'Sam', color: '#2f6b3a' })).body;
		expect(await alex.post('/api/account/invites', { kind: 'kid', name: 'Riley' })).toMatchObject({
			status: 403,
			body: { needsConsent: true },
		});
		expect((await alex.patch(`/api/members/${sam.id}`, { birthdate: '2022-05-01' })).body.needsConsent).toBe(true);
		// A grown-up's birthday is fine.
		expect((await alex.patch(`/api/members/${sam.id}`, { birthdate: '1990-05-01' })).status).toBe(200);

		// The code: a wrong one is refused, the right one gives consent.
		codes.clear();
		expect((await alex.post('/api/account/child-consent/start', {})).body).toEqual({ sentTo: 'alex@example.com' });
		const code = codes.get('alex@example.com')!;
		expect(code).toMatch(/^\d{6}$/);
		expect((await alex.post('/api/account/child-consent/start', {})).status).toBe(429);
		expect(
			(await alex.post('/api/account/child-consent/verify', { code: '000000' === code ? '111111' : '000000' })).status,
		).toBe(401);
		const given = await alex.post('/api/account/child-consent/verify', { code });
		expect(given.body.household.childConsent).toBe(true);
		// The confirmation went too (no code in it).
		expect(codes.get('alex@example.com')).toBe('');
		const log = accounts.prepare('SELECT action, email FROM child_consent_log').all();
		expect(log).toEqual([{ action: 'given', email: 'alex@example.com' }]);

		// Now children can be added, and a kid's device joins.
		expect((await alex.patch(`/api/members/${sam.id}`, { birthdate: '2022-05-01' })).status).toBe(200);
		const kidCode = (await alex.post('/api/account/invites', { kind: 'kid', memberId: sam.id })).body.code;
		const spare = (await alex.post('/api/account/invites', { kind: 'kid', name: 'Riley' })).body.code;
		const ipad = device();
		expect((await ipad.post('/api/account/join', { code: kidCode })).body).toMatchObject({ role: 'kid' });
		// When and from whose email it was given: shown to guardians, never to a kid's device.
		expect((await alex.get('/api/auth/status')).body.household).toMatchObject({
			childConsentAt: expect.any(String),
			childConsentBy: 'alex@example.com',
		});
		const kidSees = (await ipad.get('/api/auth/status')).body.household;
		expect(kidSees.childConsent).toBe(true);
		expect(kidSees).not.toHaveProperty('childConsentBy');
		expect(kidSees).not.toHaveProperty('childConsentAt');

		// Taken back: the kid's device is signed out, the unused code ends, and no child can be added.
		expect((await alex.del('/api/account/child-consent')).body.household.childConsent).toBe(false);
		expect((await ipad.get('/api/auth/status')).body).toEqual({ signedIn: false });
		expect((await device().post('/api/account/join', { code: spare })).status).not.toBe(200);
		expect((await alex.post('/api/account/invites', { kind: 'kid', name: 'Riley' })).status).toBe(403);
		// What's kept stays until a guardian removes the child.
		expect((await alex.get('/api/members')).body.map((m: { name: string }) => m.name)).toContain('Sam');
		expect(accounts.prepare('SELECT action FROM child_consent_log').all()).toEqual([
			{ action: 'given' },
			{ action: 'taken back' },
		]);
	});

	it('signs out a device unused for 6 months', async () => {
		const alex = await guardian();
		const stale = new Date(Date.now() - 183 * 86_400_000).toISOString();
		accounts.prepare('UPDATE sessions SET last_seen = ?').run(stale);
		expect((await alex.get('/api/auth/status')).body).toEqual({ signedIn: false });
		expect((await alex.get('/api/members')).status).toBe(401);
	});

	it("is a guardian's to give, on their own account", async () => {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		const code = (await alex.post('/api/account/invites', { kind: 'kid', name: 'Sam' })).body.code;
		const ipad = device();
		await ipad.post('/api/account/join', { code });
		expect((await ipad.post('/api/account/child-consent/start', {})).status).toBe(401);
		expect((await ipad.del('/api/account/child-consent')).status).toBe(401);
	});
});

describe('crash reports', () => {
	const crashes = () => accounts.prepare('SELECT * FROM crashes').all() as Record<string, unknown>[];
	const seen = () => accounts.prepare('SELECT * FROM crash_households').all() as Record<string, unknown>[];
	const report = { message: 'TypeError: x is undefined', stack: 'at Today (index-1a2b.js:1:200)', place: 'Today' };

	it('come in without signing in, and the same crash adds to its count', async () => {
		const browser = device();
		expect((await browser.post('/api/crash', { ...report, platform: 'web', version: '2611271805' })).status).toBe(204);
		expect((await browser.post('/api/crash', report)).status).toBe(204);
		expect(crashes()).toMatchObject([{ source: 'app', place: 'Today', count: 2, device: null }]);
		expect(seen()).toEqual([]);
	});

	it("note a signed-in device's household and kind, and never an email", async () => {
		const phone = await guardian();
		await phone.post('/api/crash', { ...report, message: 'Error: no account for alex@example.com' });
		const [crash] = crashes();
		expect(crash).toMatchObject({ device: 'user', message: 'Error: no account for <email>' });
		const household = accounts.prepare('SELECT id FROM households').get() as { id: string };
		expect(seen()).toMatchObject([{ household_id: household.id, count: 1 }]);
	});

	it('take only so many a minute from one device, and refuse what is not a report', async () => {
		const browser = device();
		for (let i = 0; i < 15; i++)
			await browser.post('/api/crash', { ...report, message: `Error: number ${'x'.repeat(i)}` });
		expect(crashes()).toHaveLength(10);
		expect((await browser.post('/api/crash', { stack: 'no message' })).status).toBe(400);
	});
});

describe('the admin page', () => {
	it('is there only for the admin, on their own account; to anyone else it is not there at all', async () => {
		expect((await device().get('/api/admin/overview')).status).toBe(404);
		const pat = device();
		await pat.signIn('pat@example.com');
		await pat.post('/api/account/households', { name: 'The Lees', yourName: 'Pat' });
		expect((await pat.get('/api/admin/overview')).status).toBe(404);
		const alex = await guardian();
		expect((await alex.get('/api/admin/overview')).status).toBe(200);
	});

	it("shows households by number, marking the admin's, their test accounts' and the real families", async () => {
		const pat = device();
		await pat.signIn('pat@example.com');
		await pat.post('/api/account/households', { name: 'The Lees', yourName: 'Pat' });
		const tester = device();
		await tester.signIn('tester@example.com');
		await tester.post('/api/account/households', { name: 'Test', yourName: 'T' });
		const alex = await guardian();
		await pat.post('/api/crash', { message: 'Error: broke', place: 'Today' });
		accounts
			.prepare(
				`INSERT INTO ai_daily SELECT ?, id, 'snap', 3, 2, 9000, 1200, 60000 FROM households WHERE name = 'The Lees'`,
			)
			.run(new Date().toISOString().slice(0, 10));
		// Two requests today, and one from before the last 24 hours.
		const ask = accounts.prepare(`INSERT INTO ai_asks SELECT id, ? FROM households WHERE name = 'The Lees'`);
		for (const ago of [0, 3_600_000, 90_000_000]) ask.run(new Date(Date.now() - ago).toISOString());
		const { body } = await alex.get('/api/admin/overview');
		expect(body).toMatchObject({ aiAsks: [{ household: 1, count: 2 }], aiPerDay: 60 });
		expect(body.ai).toMatchObject([{ household: 1, kind: 'snap', calls: 3, uses: 2, costMicros: 60000 }]);
		expect(body.households).toMatchObject([
			{ number: 1, tag: null, guardians: 1, kids: 0, devices: { user: 1 } },
			{ number: 2, tag: 'test' },
			{ number: 3, tag: 'you' },
		]);
		expect(body.signUps.map((u: { tag: string | null }) => u.tag)).toEqual([null, 'test', 'you']);
		expect(body.crashes).toMatchObject([{ message: 'Error: broke', households: [1] }]);
		expect(JSON.stringify(body)).not.toMatch(/Lees|pat@|Pat/);
	});

	it('counts sign-ins by way and pages opened, by household number', async () => {
		const pat = device();
		await pat.signIn('pat@example.com');
		// No household yet: nothing to count it toward.
		expect(signedIn).toEqual([]);
		await pat.post('/api/account/households', { name: 'The Lees', yourName: 'Pat' });
		const again = device();
		await again.signIn('pat@example.com');
		const lees = (accounts.prepare(`SELECT id FROM households WHERE name = 'The Lees'`).get() as { id: string }).id;
		expect(signedIn).toEqual([[lees, 'email']]);
		const today = new Date().toISOString().slice(0, 10);
		const add = accounts.prepare('INSERT INTO usage_daily VALUES (?, ?, ?, ?)');
		add.run(today, lees, 'signin:email', 2);
		add.run(today, lees, 'signin:apple', 1);
		add.run(today, lees, 'opened:recipes', 5);
		const alex = await guardian();
		const { body } = await alex.get('/api/admin/overview');
		expect(body.days).toContainEqual(expect.objectContaining({ day: today, household: 1, signIns: 3, opened: 5 }));
		expect(body.signIns).toEqual(
			expect.arrayContaining([
				{ name: 'email', household: 1, count: 2 },
				{ name: 'apple', household: 1, count: 1 },
			]),
		);
		expect(body.opened).toEqual([{ name: 'recipes', household: 1, count: 5 }]);
	});

	it("lists the users, names and emails, tagged, with how many kids but never the kids' names", async () => {
		const pat = device();
		await pat.signIn('pat@example.com');
		await pat.post('/api/account/households', { name: 'The Lees', yourName: 'Pat' });
		// Two kids with no sign-in of their own (by a stage, by a birthday) and a grown-up: counted from the household.
		await consent(pat, 'pat@example.com');
		const ruby = (await pat.post('/api/members', { name: 'Ruby', color: '#2f6b3a' })).body;
		await pat.patch(`/api/members/${ruby.id}`, { stage: 'little' });
		const juno = (await pat.post('/api/members', { name: 'Juno', color: '#2f6b3a' })).body;
		await pat.patch(`/api/members/${juno.id}`, { birthdate: '2022-05-01' });
		const gran = (await pat.post('/api/members', { name: 'Gran', color: '#2f6b3a' })).body;
		await pat.patch(`/api/members/${gran.id}`, { stage: 'adult' });
		const tester = device();
		await tester.signIn('tester@example.com');
		await tester.post('/api/account/households', { name: 'Test', yourName: 'T' });
		const alex = await guardian();
		expect((await pat.get('/api/admin/users')).status).toBe(404);
		const { body } = await alex.get('/api/admin/users');
		const byEmail = (e: string) => body.users.find((u: { emails: string[] }) => u.emails.includes(e));
		expect(byEmail('pat@example.com')).toMatchObject({
			tag: null,
			households: [{ number: 1, role: 'guardian', kids: 2 }],
		});
		expect(byEmail('tester@example.com')).toMatchObject({ tag: 'test', households: [{ number: 2 }] });
		expect(body.users.find((u: { tag: string }) => u.tag === 'you')).toBeTruthy();
		expect(JSON.stringify(body)).not.toMatch(/Ruby|Juno|Gran/);
		expect((await alex.get('/api/admin/overview')).body.households[0]).toMatchObject({ number: 1, kids: 2 });
	});
});

describe('Premium', () => {
	const row = (number: number) =>
		accounts.prepare('SELECT id, created_at AS createdAt FROM households WHERE rowid = ?').get(number) as {
			id: string;
			createdAt: string;
		};
	async function two() {
		const pat = device();
		await pat.signIn('pat@example.com');
		await pat.post('/api/account/households', { name: 'The Lees', yourName: 'Pat' });
		return { pat, alex: await guardian() };
	}

	it("is the admin's own, however their email is written, and only while they're a guardian", async () => {
		await two();
		expect(plan.why(row(1).id)).toBe(null);
		expect(plan.why(row(2).id)).toBe('admin');
		accounts.prepare(`UPDATE memberships SET role = 'kid' WHERE household_id = ?`).run(row(2).id);
		expect(plan.planOf(row(2).id)).toBe('free');
	});

	it('is given and taken back by the admin, at once', async () => {
		const { alex } = await two();
		const { id, createdAt } = row(1);
		const give = (premium: boolean) => alex.post('/api/admin/premium', { number: 1, createdAt, premium });
		expect((await give(true)).status).toBe(200);
		expect(plan.household(id).ai()).toEqual({ used: 0, limit: 25 });
		expect((await alex.get('/api/admin/overview')).body.households).toMatchObject([
			{ number: 1, premium: 'given' },
			{ number: 2, premium: 'admin' },
		]);
		await give(false);
		expect(plan.household(id).ai()).toEqual({ used: 0, limit: 5 });
	});

	it("isn't given to a different household that has the number now", async () => {
		const { alex } = await two();
		const old = { number: 1, createdAt: '2020-01-01T00:00:00.000Z', premium: true };
		expect((await alex.post('/api/admin/premium', old)).status).toBe(409);
		expect(plan.why(row(1).id)).toBe(null);
	});

	it("can't be given or looked up by anyone else", async () => {
		const { pat } = await two();
		for (const who of [pat, device()]) {
			const body = { number: 1, createdAt: row(1).createdAt, premium: true };
			expect((await who.post('/api/admin/premium', body)).status).toBe(404);
			expect((await who.post('/api/admin/find', { email: 'pat@example.com' })).status).toBe(404);
		}
		expect(plan.why(row(1).id)).toBe(null);
	});

	it('finds a household by a guardian email, as a number only', async () => {
		const { alex } = await two();
		const find = async (email: string) => (await alex.post('/api/admin/find', { email })).body;
		expect(await find(' PAT@example.com ')).toEqual({ numbers: [1] });
		expect(await find('nobody@example.com')).toEqual({ numbers: [] });
	});
});

describe('buying Premium', () => {
	const MONTH = 30 * 86_400_000;
	const homeOf = () => (accounts.prepare('SELECT id FROM households ORDER BY rowid').get() as { id: string }).id;
	/** Signed by Apple under this name: a monthly subscription, just bought for that household. */
	const signs = (name: string, household: string | undefined, over: object = {}) => {
		const signed = name.padEnd(30, '.');
		const transaction = {
			originalTransactionId: 'o1',
			transactionId: 't1',
			productId: 'com.sprigfamily.app.premium.monthly',
			environment: 'Production',
			purchaseDate: Date.now(),
			expiresDate: Date.now() + MONTH,
			signedDate: Date.now(),
			appAccountToken: household,
			...over,
		};
		signedByApple.set(signed, { transaction });
		return signed;
	};
	async function lee() {
		const pat = device();
		await pat.signIn('pat@example.com');
		await pat.post('/api/account/households', { name: 'The Lees', yourName: 'Pat' });
		return pat;
	}

	it('gives the household Premium, for everyone in it', async () => {
		const pat = await lee();
		const id = homeOf();
		expect(plan.planOf(id)).toBe('free');
		expect((await pat.post('/api/account/premium', { signed: signs('a', id) })).status).toBe(200);
		expect(plan.why(id)).toBe('bought');
		expect(plan.household(id).now()?.subscription).toMatchObject({ renews: true, paymentProblem: false });
	});

	it("isn't given for what Apple didn't sign, or couldn't be asked about, or what isn't Premium", async () => {
		const pat = await lee();
		const buy = async (signed: string) => (await pat.post('/api/account/premium', { signed })).status;
		expect(await buy('made up'.padEnd(30, '.'))).toBe(400);
		expect(await buy('busy'.padEnd(30, '.'))).toBe(503);
		expect(await buy(signs('b', homeOf(), { productId: 'com.sprigfamily.app.other' }))).toBe(400);
		expect(plan.planOf(homeOf())).toBe('free');
	});

	it("isn't anyone's but a guardian's on their own device", async () => {
		const pat = await lee();
		const signed = signs('c', homeOf());
		expect((await device().post('/api/account/premium', { signed })).status).toBe(401);
		accounts.prepare('UPDATE sessions SET wall_mode = 1').run();
		expect((await pat.post('/api/account/premium', { signed })).status).toBe(403);
		accounts.prepare('UPDATE sessions SET wall_mode = 0').run();
		accounts.prepare(`UPDATE memberships SET role = 'kid'`).run();
		expect((await pat.post('/api/account/premium', { signed })).status).toBe(403);
		expect(plan.planOf(homeOf())).toBe('free');
	});

	it("isn't taken from another household, unless it's restored, which moves it", async () => {
		const pat = await lee();
		const id = homeOf();
		await pat.post('/api/account/premium', { signed: signs('d', id) });
		const jo = device();
		await jo.signIn('jo@example.com');
		await jo.post('/api/account/households', { name: 'The Rays', yourName: 'Jo' });
		const other = (accounts.prepare('SELECT id FROM households ORDER BY rowid DESC').get() as { id: string }).id;
		const signed = 'd'.padEnd(30, '.');
		expect((await jo.post('/api/account/premium', { signed })).status).toBe(409);
		expect([plan.planOf(id), plan.planOf(other)]).toEqual(['premium', 'free']);
		expect((await jo.post('/api/account/premium', { signed, restore: true })).status).toBe(200);
		expect([plan.planOf(id), plan.planOf(other)]).toEqual(['free', 'premium']);
		// The first one's phone sending it again by itself doesn't take it back.
		expect((await pat.post('/api/account/premium', { signed })).status).toBe(409);
	});

	it("hears from Apple without signing in, and believes only what's signed", async () => {
		await lee();
		const apple = device();
		const tell = async (signedPayload: string) =>
			(await apple.post('/api/account/apple-notify', { signedPayload })).status;
		expect(await tell('made up'.padEnd(30, '.'))).toBe(400);
		expect(await tell('busy'.padEnd(30, '.'))).toBe(503);
		// Not a household of ours: nothing kept, and Apple isn't asked to send it again.
		expect(await tell(signs('e', '00000000-0000-4000-8000-000000000000'))).toBe(200);
		expect(plan.planOf(homeOf())).toBe('free');
		expect(await tell(signs('f', homeOf().toUpperCase()))).toBe(200);
		expect(plan.why(homeOf())).toBe('bought');
		expect(await tell(signs('g', homeOf(), { revocationDate: Date.now(), signedDate: Date.now() + 1000 }))).toBe(200);
		expect(plan.planOf(homeOf())).toBe('free');
	});

	it('is off in the demo', async () => {
		const visitor = device();
		expect((await visitor.post('/api/account/demo')).status).toBeLessThan(300);
		const res = await visitor.post('/api/account/premium', { signed: signs('h', undefined) });
		expect(res).toMatchObject({ status: 403, body: { demo: true } });
	});
});

describe('Google calling about a watched calendar', () => {
	it('reaches the household it names without signing in, always answered 200, and only by POST', async () => {
		await guardian();
		const { id } = accounts.prepare('SELECT id FROM households').get() as { id: string };
		notified.length = 0;
		const call = (household: string, method: 'POST' | 'GET' = 'POST') =>
			inject(server.handle, {
				method,
				url: `/api/google/notify/${household}`,
				headers: { 'x-goog-channel-id': 'ch-1', 'x-goog-channel-token': 'tok', 'x-goog-resource-state': 'exists' },
			});
		expect((await call(id)).statusCode).toBe(200);
		expect(notified).toEqual([{ household: id, channel: 'ch-1', token: 'tok', state: 'exists' }]);
		// A household that isn't there: still 200 (Google would only try again), and nothing happens.
		expect((await call('00000000-0000-0000-0000-000000000000')).statusCode).toBe(200);
		expect((await call(id, 'GET')).statusCode).toBe(401);
		expect(notified).toHaveLength(1);
	});
});

describe('the tour', () => {
	it("starts unseen for someone new, is theirs to mark seen or unseen, and never a kid's device's", async () => {
		const phone = await guardian();
		expect((await phone.get('/api/auth/status')).body.tourSeen).toBe(false);
		expect((await phone.put('/api/account/tour', { seen: true })).status).toBe(204);
		expect((await phone.get('/api/auth/status')).body.tourSeen).toBe(true);
		// Seen on one device is seen on the next.
		const ipad = device();
		await ipad.signIn('alex@example.com');
		expect((await ipad.get('/api/auth/status')).body.tourSeen).toBe(true);
		expect((await ipad.put('/api/account/tour', { seen: false })).status).toBe(204);
		expect((await phone.get('/api/auth/status')).body.tourSeen).toBe(false);
		expect((await ipad.put('/api/account/tour', { seen: 'yes' })).status).toBe(400);
		expect((await device().put('/api/account/tour', { seen: true })).status).toBe(401);
	});

	it('counts as seen for everyone who was here before it', () => {
		const file = join(mkdtempSync(join(tmpdir(), 'tour-')), 'accounts.db');
		const before = openAccounts(file);
		before.prepare("INSERT INTO users (id, name, email) VALUES ('u1', 'Sam', NULL)").run();
		// As it was before the tour: no column, one upgrade fewer.
		const version = before.pragma('user_version', { simple: true }) as number;
		before.exec('ALTER TABLE users DROP COLUMN tour_seen_at');
		before.pragma(`user_version = ${version - 1}`);
		before.close();
		const after = openAccounts(file);
		expect(after.prepare("SELECT tour_seen_at FROM users WHERE id = 'u1'").get()).toEqual({
			tour_seen_at: expect.any(String),
		});
		after.close();
	});
});

describe('signing in', () => {
	it('signs in by email code, creates a household, and reaches its data', async () => {
		const phone = device();
		expect((await phone.get('/api/members')).status).toBe(401);
		expect((await phone.get('/api/auth/status')).body).toEqual({ signedIn: false });
		await phone.post('/api/account/email/start', { email: 'Alex@Example.com' });
		expect((await phone.post('/api/account/email/verify', { email: 'alex@example.com', code: '000000x' })).status).toBe(
			401,
		);
		const ok = await phone.post('/api/account/email/verify', {
			email: 'alex@example.com',
			code: codes.get('alex@example.com')!,
		});
		expect(ok.body).toMatchObject({
			signedIn: true,
			kind: 'user',
			household: null,
			user: { email: 'alex@example.com' },
		});
		// Signed in, but in no household yet.
		expect((await phone.get('/api/members')).status).toBe(401);

		const made = await phone.post('/api/account/households', { name: 'The Kims', yourName: 'Alex' });
		expect(made.body).toMatchObject({
			household: { name: 'The Kims' },
			role: 'guardian',
			parent: true,
			parentAlways: true,
			me: { name: 'Alex' },
			unlockedBy: null,
		});
		const members = await phone.get('/api/members');
		expect(members.body).toEqual([expect.objectContaining({ name: 'Alex' })]);
		expect(made.body.memberId).toBe(members.body[0].id);
		// A guardian's own phone can change anything.
		expect((await phone.post('/api/events', event)).status).toBe(201);

		await phone.post('/api/account/signout');
		expect((await phone.get('/api/members')).status).toBe(401);
	});

	it('treats Google and email with the same address as one person', async () => {
		const a = device();
		await a.signIn('pat@gmail.com');
		await a.post('/api/account/households', { name: 'Pats', yourName: 'Pat' });
		const b = device();
		const res = await b.post('/api/account/signin/google', { idToken: 'pat.fake-token' });
		expect(res.body).toMatchObject({ household: { name: 'Pats' }, role: 'guardian' });
		// Both ways in are theirs (the setup's calendar step starts with the service they sign in with).
		expect(res.body.signIns).toEqual(['email', 'google']);
	});

	it("signs in with Sprig's own Google button (a code from Google's window), and refuses a bad code", async () => {
		const a = device();
		await a.signIn('pat@gmail.com');
		await a.post('/api/account/households', { name: 'Pats', yourName: 'Pat' });
		const b = device();
		expect((await b.post('/api/account/signin/google/code', { code: 'not-a-real-code' })).status).toBe(401);
		const res = await b.post('/api/account/signin/google/code', { code: 'pat-code-from-google' });
		expect(res.body).toMatchObject({ household: { name: 'Pats' }, role: 'guardian' });
		expect((await b.get('/api/account/config')).body).toMatchObject({ googleButton: true });
	});

	it("signs in with Google in the app: Google's pages in a sheet, then the app's secret claims it", async () => {
		const a = device();
		await a.signIn('pat@gmail.com');
		await a.post('/api/account/households', { name: 'Pats', yourName: 'Pat' });
		const app = device();
		const { url, flow, secret } = (await app.post('/api/account/signin/google/app')).body;
		const sent = new URL(url);
		expect(sent.searchParams.get('redirect_uri')).toMatch(/\/api\/account\/google\/callback$/);
		expect(sent.searchParams.get('scope')).toBe('openid email profile');
		// Not done yet; a wrong secret gets nothing.
		expect((await app.post('/api/account/signin/google/app/claim', { flow, secret })).body).toEqual({ waiting: true });
		expect(
			(await app.post('/api/account/signin/google/app/claim', { flow, secret: 'x'.repeat(secret.length) })).status,
		).toBe(404);
		// Google comes back to the sheet (no cookie there), which says to tap Done.
		const back = await device().raw(
			`/api/account/google/callback?code=pat-code-from-google&state=${sent.searchParams.get('state')}`,
		);
		expect(back.body).toContain('<h1>Signed in</h1>');
		const res = await app.post('/api/account/signin/google/app/claim', { flow, secret });
		expect(res.body).toMatchObject({ household: { name: 'Pats' }, role: 'guardian' });
		// Once only.
		expect((await app.post('/api/account/signin/google/app/claim', { flow, secret })).status).toBe(404);
	});

	it('tells the app when Google sign-in in the sheet was refused', async () => {
		const app = device();
		const { url, flow, secret } = (await app.post('/api/account/signin/google/app')).body;
		const state = new URL(url).searchParams.get('state');
		expect((await device().raw(`/api/account/google/callback?code=not-a-real-code&state=${state}`)).body).toContain(
			'Not signed in',
		);
		expect((await app.post('/api/account/signin/google/app/claim', { flow, secret })).status).toBe(401);
	});
});

describe('invites', () => {
	it('adds a second guardian, whose PIN also opens the wall', async () => {
		const alex = await guardian();
		const invite = await alex.post('/api/account/invites', { kind: 'guardian', name: 'Jordan' });
		expect(invite.body.code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);

		const jordan = device();
		// Not signed in: a guardian code needs an account.
		expect((await jordan.post('/api/account/join', { code: invite.body.code })).status).toBe(401);
		await jordan.signIn('jordan@example.com');
		expect((await jordan.get(`/api/account/join/${invite.body.code.toLowerCase()}`)).body).toMatchObject({
			kind: 'guardian',
			household: 'The Kims',
			for: 'Jordan',
		});
		expect((await jordan.post('/api/account/join', { code: invite.body.code })).body).toMatchObject({
			role: 'guardian',
			household: { name: 'The Kims' },
		});
		// One use only.
		expect((await device().get(`/api/account/join/${invite.body.code}`)).status).toBe(404);
		expect((await jordan.get('/api/members')).body.map((m: { name: string }) => m.name)).toEqual(['Alex', 'Jordan']);

		// The wall needs a guardian with a PIN.
		expect((await alex.post('/api/account/invites', { kind: 'wall' })).status).toBe(400);
		expect((await jordan.put('/api/account/pin', { pin: '12' })).status).toBe(400);
		await jordan.put('/api/account/pin', { pin: '2468' });
		await alex.put('/api/account/pin', { pin: '13579' });
		// Different lengths: the number pad can't check as the last digit goes in. The same: it can.
		expect((await alex.get('/api/auth/status')).body).toMatchObject({ guardianPins: 2, pinLength: null });
		// Changing it takes the current one.
		expect((await alex.put('/api/account/pin', { pin: '1357' })).status).toBe(403);
		await alex.put('/api/account/pin', { pin: '1357', current: '13579' });
		expect((await alex.get('/api/auth/status')).body).toMatchObject({ guardianPins: 2, pinLength: 4 });
		const wallCode = (await alex.post('/api/account/invites', { kind: 'wall' })).body.code;

		const wall = device();
		expect((await wall.post('/api/account/join', { code: wallCode })).body).toMatchObject({
			kind: 'wall',
			entered: false,
		});
		expect((await wall.get('/api/members')).status).toBe(401);
		// A PIN from before lengths were kept is learned the first time it's typed right.
		accounts.prepare(`UPDATE memberships SET pin_length = NULL`).run();
		expect((await alex.get('/api/auth/status')).body.pinLength).toBe(null);
		expect((await wall.post('/api/auth/enter', { pin: '0000' })).body).toEqual({ error: 'Wrong PIN' });
		// Either guardian's PIN. Entering also unlocks it for changes.
		expect((await wall.post('/api/auth/enter', { pin: '2468' })).body).toMatchObject({
			entered: true,
			parent: true,
			parentAlways: false,
			role: 'wall',
			me: null,
			unlockedBy: 'Jordan',
		});
		expect(accounts.prepare(`SELECT pin_length FROM memberships WHERE pin_length IS NOT NULL`).all()).toEqual([
			{ pin_length: 4 },
		]);
		expect((await wall.post('/api/events', event)).status).toBe(201);
		await wall.post('/api/auth/parent/lock');
		const locked = await wall.post('/api/events', event);
		expect(locked).toMatchObject({ status: 403, body: { locked: true } });
		// Looking (and the kids' own things) still works while locked.
		expect(
			(
				await wall.get(
					'/api/events?from=2099-01-01T00:00:00Z&to=2099-01-02T00:00:00Z&fromDay=2099-01-01&toDay=2099-01-02',
				)
			).status,
		).toBe(200);
		expect((await wall.post('/api/auth/parent/lock')).body.unlockedBy).toBeNull();
		expect((await wall.post('/api/auth/parent', { pin: '1357' })).body.unlockedBy).toBe('Alex');
		expect((await wall.post('/api/events', event)).status).toBe(201);

		// Locking the wall goes back to the PIN screen.
		await wall.post('/api/auth/lock-wall');
		expect((await wall.get('/api/members')).status).toBe(401);

		// Settings lists both guardians and the wall; a guardian signs the wall out.
		const household = (await alex.get('/api/account/household')).body;
		expect(household.people).toMatchObject([
			{ name: 'Alex', role: 'guardian', account: true, hasPin: true },
			{ name: 'Jordan', role: 'guardian' },
		]);
		const wallDevice = household.devices.find((d: { kind: string }) => d.kind === 'wall');
		expect(wallDevice.who).toBe('Wall');
		expect((await alex.post(`/api/auth/devices/${wallDevice.id}/sign-out`)).status).toBe(204);
		expect((await wall.get('/api/auth/status')).body).toEqual({ signedIn: false });
	});

	it("adds a kid's device without an account, which a guardian's PIN unlocks", async () => {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		const code = (await alex.post('/api/account/invites', { kind: 'kid', name: 'Sam' })).body.code;
		const ipad = device();
		expect((await ipad.post('/api/account/join', { code })).body).toMatchObject({
			kind: 'device',
			role: 'kid',
			parent: false,
		});
		const sam = (await ipad.get('/api/members')).body.find((m: { name: string }) => m.name === 'Sam');
		expect((await ipad.get('/api/auth/status')).body.memberId).toBe(sam.id);
		expect((await ipad.post('/api/events', event)).status).toBe(403);
		// AI: not on a kid's device, until a guardian's PIN unlocks it, and not once it's locked again. (No AI in
		// tests: 503 is getting through to it.)
		const askAi = async () => [
			(await ipad.post('/api/capture', { text: 'Milk', timeZone: 'UTC' })).status,
			(await ipad.post('/api/recipes/read', { text: 'Soup' })).status,
			(await ipad.post('/api/recipes/ideas', { time: null, kind: null, ask: null, seen: [] })).status,
			(await ipad.post('/api/recipes/surprise', { time: null, kind: null, ask: null, weather: null, seen: [] })).status,
		];
		expect(await askAi()).toEqual([403, 403, 403, 403]);
		expect((await ipad.post('/api/auth/parent', { pin: '0000' })).status).toBe(403);
		expect(await askAi()).toEqual([403, 403, 403, 403]);
		expect((await ipad.post('/api/auth/parent', { pin: '1357' })).body.parent).toBe(true);
		expect(await askAi()).toEqual([503, 503, 503, 503]);
		await ipad.post('/api/auth/parent/lock');
		expect(await askAi()).toEqual([403, 403, 403, 403]);
		// A guardian can't be removed down to none, but a kid's sign-in can.
		const people = (await alex.get('/api/account/household')).body.people;
		expect((await ipad.get('/api/account/household')).status).toBe(403);
		expect((await alex.del(`/api/account/memberships/${people[0].membershipId}`)).status).toBe(400);
		expect((await alex.del(`/api/account/memberships/${people[1].membershipId}`)).status).toBe(204);
		expect((await ipad.get('/api/members')).status).toBe(401);
		expect((await ipad.get('/api/auth/status')).body).toEqual({ signedIn: false });
	});

	it("checks a guardian's PIN for leaving kid mode, even on a guardian's own phone", async () => {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		expect((await alex.post('/api/auth/check-pin', { pin: '0000' })).status).toBe(403);
		expect((await alex.post('/api/auth/check-pin', { pin: '1357' })).status).toBe(204);
		// Nothing else changes: still a guardian's own phone.
		expect((await alex.get('/api/auth/status')).body).toMatchObject({ parent: true, parentAlways: true });
		expect((await device().post('/api/auth/check-pin', { pin: '1357' })).status).toBe(401);
	});

	it('locks out a device after five wrong PINs', async () => {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		const wall = device();
		await wall.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'wall' })).body.code,
		});
		for (let i = 0; i < 5; i++) await wall.post('/api/auth/enter', { pin: '0000' });
		expect((await wall.post('/api/auth/enter', { pin: '1357' })).body.error).toMatch(/Too many/);
	});
});

describe("App Review's account", () => {
	it('signs in with its fixed code, and no email goes out', async () => {
		const reviewer = device();
		expect((await reviewer.post('/api/account/email/start', { email: 'Review@Sprig-Family.com' })).status).toBe(200);
		expect(codes.has('review@sprig-family.com')).toBe(false);
		expect(
			(await reviewer.post('/api/account/email/verify', { email: 'review@sprig-family.com', code: '111111' })).status,
		).toBe(401);
		const signedIn = await reviewer.post('/api/account/email/verify', {
			email: 'review@sprig-family.com',
			code: '246810',
		});
		expect(signedIn.status).toBe(200);
		expect(signedIn.body.signedIn).toBe(true);
		// Anyone else still gets a code by email.
		await device().post('/api/account/email/start', { email: 'sam@example.com' });
		expect(codes.get('sam@example.com')).toMatch(/^\d{6}$/);
	});
});

describe('connecting Google Calendar', () => {
	it('sends the person to Google and back, and hands their account to their household', async () => {
		connected.length = 0;
		const alex = await guardian();
		const start = await alex.raw('/api/account/google/connect');
		expect(start.statusCode).toBe(302);
		const google = new URL(String(start.headers.location));
		expect(google.searchParams.get('hint')).toBe('alex@example.com');
		const state = google.searchParams.get('state')!;

		// Someone else's browser can't finish it.
		const other = device();
		expect((await other.raw(`/api/account/google/callback?code=c&state=${state}`)).headers.location).toMatch(
			/calendar=That%20took/,
		);
		// The same state works once, from the device that started it.
		const again = new URL(String((await alex.raw('/api/account/google/connect')).headers.location)).searchParams.get(
			'state',
		)!;
		const done = await alex.raw(`/api/account/google/callback?code=c1&state=${again}`);
		expect(done.headers.location).toBe('/?calendar=connected');
		expect(connected).toEqual([
			{
				memberId: (await alex.get('/api/auth/status')).body.memberId,
				account: 'alex@gmail.com',
				refreshToken: 'refresh-c1',
			},
		]);
		expect((await alex.raw(`/api/account/google/callback?code=c1&state=${again}`)).headers.location).toMatch(
			/took%20too%20long/,
		);

		// The wall has no account of its own to connect.
		await alex.put('/api/account/pin', { pin: '1357' });
		const wall = device();
		await wall.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'wall' })).body.code,
		});
		expect((await wall.raw('/api/account/google/connect')).headers.location).toMatch(/your%20own%20account/);
	});
});

describe('the household from before accounts', () => {
	it('is claimed with the logged code by picking who you are', async () => {
		const file = join(dir, 'calendar.db');
		const old = openDb(file);
		old
			.prepare(`INSERT INTO members (id, name, color) VALUES ('m1', 'Matt', '#2f7de1'), ('m2', 'Riley', '#e0457b')`)
			.run();
		old.close();
		let logged = '';
		adoptLegacy(accounts, dir, file, join(dir, 'photos'), (m) => (logged = m));
		expect(accounts.prepare('SELECT db_file, photos_dir FROM households').get()).toEqual({
			db_file: 'calendar.db',
			photos_dir: 'photos',
		});
		const code = /([A-Z2-9]{4}-[A-Z2-9]{4})/.exec(logged)![1];

		const phone = device();
		await phone.signIn('matt@example.com');
		expect((await phone.get(`/api/account/join/${code}`)).body).toMatchObject({
			kind: 'guardian',
			household: 'Home',
			choose: [
				{ id: 'm1', name: 'Matt' },
				{ id: 'm2', name: 'Riley' },
			],
		});
		expect((await phone.post('/api/account/join', { code })).status).toBe(400);
		expect((await phone.post('/api/account/join', { code, memberId: 'm1' })).body).toMatchObject({
			role: 'guardian',
			memberId: 'm1',
		});
		expect((await phone.get('/api/members')).body).toHaveLength(2);
		// Claimed: no new code on the next start.
		logged = '';
		adoptLegacy(accounts, dir, file, join(dir, 'photos'), (m) => (logged = m));
		expect(logged).toBe('');
	});
});

describe('privacy', () => {
	const range = '/api/events?from=2099-01-01T00:00:00Z&to=2099-01-02T00:00:00Z&fromDay=2099-01-01&toDay=2099-01-02';
	const at = (h: number) => `2099-01-01T${String(h).padStart(2, '0')}:00:00.000Z`;

	it('shows each person, kid and the wall only what they may see', async () => {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		// Jordan, a second guardian; Sam, a kid on their own device; and the wall.
		const jordan = device();
		await jordan.signIn('jordan@example.com');
		await jordan.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'guardian', name: 'Jordan' })).body.code,
		});
		const ipad = device();
		await ipad.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'kid', name: 'Sam' })).body.code,
		});
		const wall = device();
		await wall.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'wall' })).body.code,
		});
		await wall.post('/api/auth/enter', { pin: '1357' });
		await wall.post('/api/auth/parent/lock');

		const people = (await alex.get('/api/members')).body as { id: string; name: string }[];
		const id = (name: string) => people.find((p) => p.name === name)!.id;
		// Sam is a kid (born a few years ago).
		const born = `${new Date().getFullYear() - 4}-01-01`;
		expect((await alex.patch(`/api/members/${id('Sam')}`, { birthdate: born })).status).toBe(200);

		const add = (title: string, h: number, memberIds: string[], visibility?: string) =>
			alex.post('/api/events', {
				title,
				allDay: false,
				start: at(h),
				end: at(h + 1),
				memberIds,
				location: '1 Main St',
				...(visibility ? { visibility } : {}),
			});
		const therapy = (await add('Therapy', 9, [id('Alex')], 'private')).body;
		const work = (await add('Work call', 11, [id('Alex')], 'busy')).body;
		await add("Sam's doctor", 13, [id('Sam')], 'private');
		await add('Park', 15, []);

		const seen = async (who: ReturnType<typeof device>) =>
			((await who.get(range)).body as { title: string; location: string | null; busy?: boolean }[]).map((e) =>
				e.busy ? `busy:${e.location}` : e.title,
			);
		expect(await seen(alex)).toEqual(['Therapy', 'Work call', "Sam's doctor", 'Park']);
		// Another guardian: not Alex's private event, Alex's busy time, but all of the kids' events.
		expect(await seen(jordan)).toEqual(['busy:null', "Sam's doctor", 'Park']);
		expect(await seen(ipad)).toEqual(['busy:null', "Sam's doctor", 'Park']);
		// The wall is no one in particular.
		expect(await seen(wall)).toEqual(['busy:null', 'Park']);

		// What can't be seen can't be opened or changed.
		expect((await jordan.patch(`/api/events/${therapy.id}`, { title: 'x' })).status).toBe(404);
		expect((await jordan.patch(`/api/events/${work.id}`, { title: 'x' })).status).toBe(403);
		expect((await jordan.put(`/api/events/${work.id}/visibility`, { visibility: 'everyone' })).status).toBe(403);
		// Alex makes it everyone's again.
		expect((await alex.put(`/api/events/${work.id}/visibility`, { visibility: null })).body.visibility).toBe(
			'everyone',
		);
		expect(await seen(wall)).toEqual(['Work call', 'Park']);

		// Lists: a kid adds and ticks, but naming and the when and who are a grown-up's; the wall edits
		// an item without the PIN (its ✏️), and also moves the list's order (an unticked item leaves it).
		const groceries = (await alex.post('/api/lists', { title: 'Groceries' })).body[0];
		expect((await ipad.post('/api/lists', { title: 'Mine' })).status).toBe(403);
		const milk = (await ipad.post(`/api/lists/${groceries.id}/items`, { title: 'Milk' })).body[0].items[0];
		expect((await ipad.patch(`/api/lists/items/${milk.id}`, { done: true })).status).toBe(200);
		expect((await ipad.patch(`/api/lists/items/${milk.id}`, { title: 'Chocolate milk' })).status).toBe(403);
		expect((await ipad.patch(`/api/lists/items/${milk.id}`, { due: '2099-01-01' })).status).toBe(403);
		expect((await ipad.del(`/api/lists/items/${milk.id}`)).status).toBe(403);
		expect((await wall.patch(`/api/lists/items/${milk.id}`, { title: '🥛 Milk' })).status).toBe(200);
		expect((await wall.put('/api/settings/listOrder', { value: { groceries: ['milk'] } })).status).toBe(200);
		expect((await wall.put('/api/settings/listColors', { value: {} })).status).toBe(403);

		// Alerts on phones are for grown-ups.
		const sub = (n: string) => ({
			subscription: { endpoint: `https://push.test/${n}`, keys: { p256dh: 'p', auth: 'a' } },
			timeZone: 'America/Los_Angeles',
		});
		expect((await alex.post('/api/push', sub('alex'))).status).toBe(204);
		expect((await ipad.post('/api/push', sub('ipad'))).status).toBe(403);
		expect((await wall.post('/api/push', sub('wall'))).status).toBe(403);
		// Saying and snapping are a grown-up's too.
		expect((await ipad.post('/api/capture', { text: 'Milk', timeZone: 'UTC' })).status).toBe(403);
		// Learning: a guardian turns it on; Sam's device plays as Sam, and only Sam.
		const today = new Date().toISOString().slice(0, 10);
		expect((await ipad.put(`/api/learn/${id('Sam')}`, { today, enabled: true })).status).toBe(403);
		expect((await alex.put(`/api/learn/${id('Sam')}`, { today, enabled: true })).body.enabled).toBe(true);
		const played = { today, game: 'adding', level: 1, rounds: 3, firstTry: 3 };
		expect((await ipad.post(`/api/learn/${id('Sam')}/done`, played)).status).toBe(200);
		expect((await ipad.post(`/api/learn/${id('Alex')}/done`, played)).status).toBe(403);
		// Recording the animals' noises is a grown-up's.
		expect((await ipad.del('/api/learn/sounds/cow')).status).toBe(403);
		expect((await alex.del('/api/learn/sounds/cow')).status).toBe(204);

		// A kid's own device puts stars in jars only with a parent there.
		const place = await ipad.post('/api/rewards/place', { memberId: id('Sam'), today: '2099-01-01', places: [] });
		expect(place).toMatchObject({ status: 403, body: { locked: true } });

		// Handing a reward over, rating a recipe and cooking together are a grown-up's. (A special day's
		// reminder is an alert on your own phone, which kids' devices don't get.)
		expect((await ipad.post('/api/rewards/wins/w1/given')).status).toBe(403);
		expect((await ipad.post('/api/rewards/wins/w1/undo')).status).toBe(403);
		expect((await ipad.put(`/api/recipes/r1/ratings/${id('Sam')}`, { stars: 5 })).status).toBe(403);
		expect((await ipad.post('/api/recipes/r1/cook')).status).toBe(403);
		expect((await ipad.del('/api/recipes/r1/cook')).status).toBe(403);
		const reminder = { key: 'date:2099-01-01', name: 'Grandma visits', before: null };
		expect((await ipad.post('/api/special-reminders', reminder)).status).toBe(403);
		expect((await alex.post('/api/special-reminders', reminder)).status).toBe(201);
	});
});

describe("the account holder and people's colors", () => {
	async function family() {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		const jordan = device();
		await jordan.signIn('jordan@example.com');
		await jordan.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'guardian', name: 'Jordan' })).body.code,
		});
		await jordan.put('/api/account/pin', { pin: '2468' });
		const ipad = device();
		await ipad.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'kid', name: 'Sam' })).body.code,
		});
		const people = (await alex.get('/api/members')).body as { id: string; name: string }[];
		const id = (name: string) => people.find((p) => p.name === name)!.id;
		return { alex, jordan, ipad, id };
	}
	const colorOf = async (who: ReturnType<typeof device>, memberId: string) =>
		((await who.get('/api/members')).body as { id: string; color: string; colorAsked: unknown }[]).find(
			(m) => m.id === memberId,
		)!;

	it('makes whoever made the household its holder, who can hand it over', async () => {
		const { alex, jordan } = await family();
		expect((await alex.get('/api/auth/status')).body).toMatchObject({ holder: true, holderName: 'Alex' });
		expect((await jordan.get('/api/auth/status')).body).toMatchObject({ holder: false, holderName: 'Alex' });
		const people = (await alex.get('/api/account/household')).body.people as {
			name: string;
			membershipId: string;
			holder: boolean;
		}[];
		expect(people.map((p) => [p.name, p.holder])).toEqual([
			['Alex', true],
			['Jordan', false],
			['Sam', false],
		]);
		const to = (name: string) => people.find((p) => p.name === name)!.membershipId;
		// Only the holder hands it over, and only to a guardian.
		expect((await jordan.post('/api/account/holder', { membershipId: to('Jordan') })).status).toBe(403);
		expect((await alex.post('/api/account/holder', { membershipId: to('Sam') })).status).toBe(400);
		expect((await alex.post('/api/account/holder', { membershipId: to('Jordan') })).body).toMatchObject({
			holder: false,
			holderName: 'Jordan',
		});
		expect((await jordan.get('/api/auth/status')).body.holder).toBe(true);
		// Jordan taken out: the longest-standing guardian holds it again.
		await jordan.del(`/api/account/memberships/${to('Jordan')}`);
		expect((await alex.get('/api/auth/status')).body.holder).toBe(true);
	});

	it("makes a grown-up who joined with a kid's code a guardian, and shares the holder's role", async () => {
		const { alex, jordan } = await family();
		// Susan, a grown-up, joined on her iPad with a kid's code while signed in: she's a kid.
		const ipad = device();
		await ipad.signIn('susan@example.com');
		await ipad.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'kid', name: 'Susan' })).body.code,
		});
		const people = async () =>
			(await alex.get('/api/account/household')).body.people as {
				name: string;
				membershipId: string;
				role: string;
				holder: boolean;
				coHolder: boolean;
			}[];
		const ship = async (name: string) => (await people()).find((p) => p.name === name)!.membershipId;
		expect((await people()).find((p) => p.name === 'Susan')).toMatchObject({ role: 'kid' });

		// A new code on her iPhone, signed in as her too: told to just sign in instead.
		const iphone = device();
		await iphone.signIn('other@example.com');
		const again = await iphone.post('/api/account/join', {
			code: (
				await alex.post('/api/account/invites', {
					kind: 'kid',
					memberId: (await alex.get('/api/members')).body.find((m: { name: string }) => m.name === 'Susan').id,
				})
			).body.code,
		});
		expect(again.status).toBe(409);
		expect(again.body.error).toContain('susan@example.com');

		// Only a holder changes roles; a kid without an account can't be made a guardian.
		expect((await jordan.patch(`/api/account/memberships/${await ship('Susan')}`, { role: 'guardian' })).status).toBe(
			403,
		);
		expect((await alex.patch(`/api/account/memberships/${await ship('Sam')}`, { role: 'guardian' })).status).toBe(400);
		expect(
			(await alex.patch(`/api/account/memberships/${await ship('Susan')}`, { role: 'guardian', coHolder: true }))
				.status,
		).toBe(204);
		expect((await people()).find((p) => p.name === 'Susan')).toMatchObject({ role: 'guardian', coHolder: true });

		// A co-holder does what the holder does, but the holder stays the holder.
		expect((await ipad.get('/api/auth/status')).body).toMatchObject({
			role: 'guardian',
			holder: true,
			holderName: 'Alex',
		});
		expect((await ipad.patch(`/api/account/memberships/${await ship('Jordan')}`, { coHolder: true })).status).toBe(204);
		expect((await jordan.get('/api/auth/status')).body.holder).toBe(true);
		expect((await jordan.patch(`/api/account/memberships/${await ship('Alex')}`, { coHolder: false })).status).toBe(
			400,
		);
		expect((await alex.patch(`/api/account/memberships/${await ship('Jordan')}`, { coHolder: false })).status).toBe(
			204,
		);
		expect((await jordan.get('/api/auth/status')).body.holder).toBe(false);
	});

	it("waits for the holder to approve anyone else's change to a color", async () => {
		const { alex, jordan, ipad, id } = await family();
		// The holder's own change, and to a kid's: at once.
		expect((await alex.put(`/api/members/${id('Alex')}/color`, { color: '#1F5FBF' })).body).toMatchObject({
			asked: false,
			member: { color: '#1f5fbf' },
		});
		expect((await alex.put(`/api/members/${id('Sam')}/color`, { color: '#b3245e' })).body.asked).toBe(false);
		// Jordan's own: asked, not made; and never someone else's grown-up color.
		expect((await jordan.put(`/api/members/${id('Jordan')}/color`, { color: '#6a3fb5' })).body).toMatchObject({
			asked: true,
			member: { color: expect.not.stringMatching('#6a3fb5') },
		});
		expect((await jordan.put(`/api/members/${id('Alex')}/color`, { color: '#6a3fb5' })).status).toBe(403);
		expect((await alex.put(`/api/members/${id('Jordan')}/color`, { color: '#6a3fb5' })).status).toBe(403);
		expect(await colorOf(alex, id('Jordan'))).toMatchObject({ colorAsked: { color: '#6a3fb5', by: 'Jordan' } });
		// Not through the side door either.
		expect((await jordan.patch(`/api/members/${id('Jordan')}`, { color: '#6a3fb5' })).status).toBe(400);
		// Only the holder answers.
		expect((await jordan.post(`/api/members/${id('Jordan')}/color/answer`, { approve: true })).status).toBe(403);
		expect((await alex.post(`/api/members/${id('Jordan')}/color/answer`, { approve: true })).body).toMatchObject({
			color: '#6a3fb5',
			colorAsked: null,
		});

		// A kid's, by another parent: waits too; declined, it stays as it was.
		await jordan.put(`/api/members/${id('Sam')}/color`, { color: '#13a3b5' });
		await alex.post(`/api/members/${id('Sam')}/color/answer`, { approve: false });
		expect(await colorOf(alex, id('Sam'))).toMatchObject({ color: '#b3245e', colorAsked: null });

		// A young kid can't ask for their own; at 7 they can, from their own device.
		expect((await ipad.put(`/api/members/${id('Sam')}/color`, { color: '#13a3b5' })).status).toBe(403);
		await alex.patch(`/api/members/${id('Sam')}`, { birthdate: `${new Date().getFullYear() - 8}-01-01` });
		expect((await ipad.put(`/api/members/${id('Sam')}/color`, { color: '#13a3b5' })).body.asked).toBe(true);
		expect((await ipad.put(`/api/members/${id('Alex')}/color`, { color: '#13a3b5' })).status).toBe(403);
	});

	it("keeps the household's accent and texture (the wall's) to the holder", async () => {
		const { alex, jordan } = await family();
		expect((await jordan.put('/api/settings/accent', { value: 'blue' })).status).toBe(403);
		expect((await alex.put('/api/settings/accent', { value: 'blue' })).status).toBe(200);
		expect((await jordan.get('/api/settings')).body.accent).toBe('blue');
		// And its texture ('' for none).
		expect((await jordan.put('/api/settings/texture', { value: 'paper' })).status).toBe(403);
		expect((await alex.put('/api/settings/texture', { value: 'paper' })).status).toBe(200);
		expect((await jordan.get('/api/settings')).body.texture).toBe('paper');
		expect((await alex.put('/api/settings/texture', { value: '' })).status).toBe(200);
		expect((await jordan.get('/api/settings')).body.texture).toBe('');
	});
});

describe('wall mode', () => {
	it("turns a guardian's own device into the wall, and back only with a PIN", async () => {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		const jordan = device();
		await jordan.signIn('jordan@example.com');
		await jordan.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'guardian', name: 'Jordan' })).body.code,
		});
		await jordan.put('/api/account/pin', { pin: '2468' });
		await device().post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'kid', name: 'Sam' })).body.code,
		});
		const people = (await alex.get('/api/members')).body as { id: string; name: string }[];
		const id = (name: string) => people.find((p) => p.name === name)!.id;
		await alex.post('/api/events', { ...event, title: 'Therapy', memberIds: [id('Alex')], visibility: 'private' });

		// Alex's iPad: Alex, until wall mode is on.
		const ipad = device();
		await ipad.signIn('alex@example.com');
		expect((await ipad.post('/api/auth/wall-mode', { on: true })).body).toMatchObject({
			role: 'wall',
			wallMode: true,
			parent: false,
			memberId: null,
			me: null,
		});
		// The wall: Alex's private event hidden, and changes locked.
		const range =
			'/api/events?from=2098-12-31T00:00:00.000Z&to=2099-01-02T00:00:00.000Z&fromDay=2098-12-31&toDay=2099-01-02';
		expect((await ipad.get(range)).body.map((e: { title: string }) => e.title)).toEqual([]);
		expect((await ipad.post('/api/events', event)).status).toBe(403);
		// Back to Alex's account: not without a PIN.
		expect((await ipad.post('/api/auth/wall-mode', { on: false })).status).toBe(403);

		// Jordan's PIN unlocks it: a new color asked for there is Jordan's asking.
		expect((await ipad.post('/api/auth/parent', { pin: '2468' })).body).toMatchObject({
			parent: true,
			unlockedBy: 'Jordan',
		});
		expect((await ipad.put(`/api/members/${id('Sam')}/color`, { color: '#13a3b5' })).body.member.colorAsked).toEqual({
			color: '#13a3b5',
			by: 'Jordan',
		});

		expect((await ipad.post('/api/auth/wall-mode', { on: false })).body).toMatchObject({
			role: 'guardian',
			wallMode: false,
			parentAlways: true,
			me: { name: 'Alex' },
		});
		expect((await ipad.get(range)).body.map((e: { title: string }) => e.title)).toEqual(['Therapy']);
		// Only a guardian's own device turns it on.
		const wall = device();
		await wall.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'wall' })).body.code,
		});
		expect((await wall.post('/api/auth/wall-mode', { on: true })).status).toBe(401);
	});
});

describe('a forgotten PIN', () => {
	it('changes a PIN only with the current one, and resets a forgotten one with an emailed code', async () => {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		expect((await alex.put('/api/account/pin', { pin: '2222', current: '0000' })).status).toBe(403);

		// A kid's device locked out by wrong PINs.
		const ipad = device();
		await ipad.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'kid', name: 'Sam' })).body.code,
		});
		for (let i = 0; i < 5; i++) await ipad.post('/api/auth/parent', { pin: '0000' });
		expect((await ipad.post('/api/auth/parent', { pin: '1357' })).status).toBe(403);

		// Forgot it: a code to Alex's email, then a new PIN; the lockout lifts.
		// Settings shows it locked, and a guardian can let it try again from there.
		const locked = ((await alex.get('/api/account/household')).body.devices as { id: string; locked: boolean }[]).find(
			(d) => d.locked,
		)!;
		expect((await alex.post(`/api/account/devices/${locked.id}/unlock`)).status).toBe(204);
		expect((await ipad.post('/api/auth/parent', { pin: '1357' })).body).toMatchObject({ parent: true });
		await ipad.post('/api/auth/parent/lock');
		for (let i = 0; i < 5; i++) await ipad.post('/api/auth/parent', { pin: '0000' });

		expect((await alex.post('/api/account/pin/forgot')).body).toEqual({ sentTo: 'alex@example.com' });
		expect((await alex.post('/api/account/pin/forgot')).status).toBe(429);
		expect((await alex.post('/api/account/pin/reset', { code: '000000', pin: '2468' })).status).toBe(401);
		expect(
			(await alex.post('/api/account/pin/reset', { code: codes.get('alex@example.com')!, pin: '2468' })).status,
		).toBe(200);
		expect((await ipad.post('/api/auth/parent', { pin: '2468' })).body).toMatchObject({ parent: true });
		// Used once.
		expect(
			(await alex.post('/api/account/pin/reset', { code: codes.get('alex@example.com')!, pin: '1111' })).status,
		).toBe(401);
	});

	it("lets the account holder clear another guardian's PIN, and no one else", async () => {
		const alex = await guardian();
		await alex.put('/api/account/pin', { pin: '1357' });
		const jordan = device();
		await jordan.signIn('jordan@example.com');
		await jordan.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'guardian', name: 'Jordan' })).body.code,
		});
		await jordan.put('/api/account/pin', { pin: '2468' });
		const people = (await alex.get('/api/account/household')).body.people as {
			name: string;
			membershipId: string;
			hasPin: boolean;
		}[];
		const ship = (name: string) => people.find((p) => p.name === name)!.membershipId;
		expect((await jordan.del(`/api/account/memberships/${ship('Alex')}/pin`)).status).toBe(403);
		expect((await alex.del(`/api/account/memberships/${ship('Jordan')}/pin`)).status).toBe(204);
		expect((await jordan.get('/api/auth/status')).body.hasPin).toBe(false);
		// With none, Jordan sets a new one without the old.
		expect((await jordan.put('/api/account/pin', { pin: '8642' })).status).toBe(200);
	});
});

describe('deleting an account', () => {
	async function family() {
		const alex = await guardian();
		const jordan = device();
		await jordan.signIn('jordan@example.com');
		await jordan.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'guardian', name: 'Jordan' })).body.code,
		});
		const ipad = device();
		await ipad.post('/api/account/join', {
			code: (await alex.post('/api/account/invites', { kind: 'kid', name: 'Sam' })).body.code,
		});
		return { alex, jordan, ipad };
	}

	it('leaves a household someone else holds: the family keeps them in its list', async () => {
		const { alex, jordan, ipad } = await family();
		expect((await jordan.get('/api/account/delete')).body).toEqual([{ household: 'The Kims', deleted: false }]);
		expect((await jordan.del('/api/account/delete')).status).toBe(204);
		expect((await jordan.get('/api/auth/status')).body).toEqual({ signedIn: false });

		const people = (await alex.get('/api/account/household')).body.people as { name: string; account: boolean }[];
		expect(people.map((p) => [p.name, p.account])).toEqual([
			['Alex', true],
			['Jordan', false],
			['Sam', false],
		]);
		expect((await ipad.get('/api/members')).status).toBe(200);
		// Signing in again is a new account, in no household.
		await jordan.signIn('jordan@example.com');
		expect((await jordan.get('/api/auth/status')).body).toMatchObject({ household: null, households: [] });
	});

	it("deletes the holder's household for everyone, files and all", async () => {
		const { alex, jordan, ipad } = await family();
		const id = (await alex.get('/api/auth/status')).body.household.id;
		expect(existsSync(join(dir, 'households', id, 'calendar.db'))).toBe(true);
		expect((await alex.get('/api/account/delete')).body).toEqual([{ household: 'The Kims', deleted: true }]);

		expect((await alex.del('/api/account/delete')).status).toBe(204);
		expect(existsSync(join(dir, 'households', id))).toBe(false);
		// Its backups are noted for clearing from the bucket.
		expect(accounts.prepare('SELECT db_file FROM gone_backups').all()).toEqual([
			{ db_file: `households/${id}/calendar.db` },
		]);
		expect((await alex.get('/api/auth/status')).body).toEqual({ signedIn: false });
		// Jordan is still signed in, with no household; the kid's device is signed out.
		expect((await jordan.get('/api/auth/status')).body).toMatchObject({
			signedIn: true,
			household: null,
			households: [],
		});
		expect((await ipad.get('/api/auth/status')).body).toEqual({ signedIn: false });
	});

	it('keeps the household for a co-holder, who holds it from then on', async () => {
		const { alex, jordan } = await family();
		const people = (await alex.get('/api/account/household')).body.people as { name: string; membershipId: string }[];
		await alex.patch(`/api/account/memberships/${people.find((p) => p.name === 'Jordan')!.membershipId}`, {
			coHolder: true,
		});
		expect((await alex.get('/api/account/delete')).body).toEqual([{ household: 'The Kims', deleted: false }]);
		expect((await alex.del('/api/account/delete')).status).toBe(204);
		expect((await jordan.get('/api/auth/status')).body).toMatchObject({ holder: true, holderName: 'Jordan' });
	});

	it('keeps the household when the holder hands it on first', async () => {
		const { alex, jordan } = await family();
		const people = (await alex.get('/api/account/household')).body.people as { name: string; membershipId: string }[];
		await alex.post('/api/account/holder', { membershipId: people.find((p) => p.name === 'Jordan')!.membershipId });
		expect((await alex.del('/api/account/delete')).status).toBe(204);
		expect((await jordan.get('/api/members')).status).toBe(200);
	});
});

describe('the phone app', () => {
	const APP = 'capacitor://localhost';
	const call = (method: string, url: string, headers: Record<string, string> = {}, payload?: object) =>
		inject(server.handle, { method: method as 'GET', url, payload, headers: { origin: APP, ...headers } });

	it('may call from its own origin, and is told what it may send', async () => {
		const res = await call('OPTIONS', '/api/members', { 'access-control-request-method': 'POST' });
		expect(res.statusCode).toBe(204);
		expect(res.headers['access-control-allow-origin']).toBe(APP);
		expect(res.headers['access-control-allow-headers']).toContain('authorization');
		// Not another website.
		const other = await inject(server.handle, {
			method: 'OPTIONS',
			url: '/api/members',
			headers: { origin: 'https://evil.test' },
		});
		expect(other.headers['access-control-allow-origin']).toBeUndefined();
	});

	it('gets its token in a header and uses it instead of a cookie, with a media key for pictures', async () => {
		await call('POST', '/api/account/email/start', {}, { email: 'alex@example.com' });
		const signedIn = await call(
			'POST',
			'/api/account/email/verify',
			{},
			{ email: 'alex@example.com', code: codes.get('alex@example.com')! },
		);
		const token = String(signedIn.headers['x-session-token']);
		const media = String(signedIn.headers['x-media-key']);
		expect(token.length).toBeGreaterThan(20);
		expect(signedIn.headers['access-control-expose-headers']).toContain('x-session-token');

		const auth = { authorization: `Bearer ${token}` };
		expect(
			(await call('POST', '/api/account/households', auth, { name: 'The Kims', yourName: 'Alex' })).statusCode,
		).toBe(201);
		expect((await call('GET', '/api/members', auth)).statusCode).toBe(200);

		// The media key opens pictures (here: none by that id, so the household says not found), and nothing else.
		expect((await call('GET', `/api/photos/nope/full?media=${media}`)).statusCode).toBe(404);
		// One character off (whichever it ends in).
		const wrong = media.slice(0, -1) + (media.endsWith('x') ? 'y' : 'x');
		expect((await call('GET', `/api/photos/nope/full?media=${wrong}`)).statusCode).toBe(401);
		expect((await call('GET', `/api/members?media=${media}`)).statusCode).toBe(401);
		// Signed out, it stops working.
		await call('POST', '/api/account/signout', auth);
		expect((await call('GET', `/api/photos/nope/full?media=${media}`)).statusCode).toBe(401);
	});

	it('connects Google Calendar through a one-time link, in a Safari sheet without its cookie', async () => {
		connected.length = 0;
		await call('POST', '/api/account/email/start', {}, { email: 'alex@example.com' });
		const signedIn = await call(
			'POST',
			'/api/account/email/verify',
			{},
			{ email: 'alex@example.com', code: codes.get('alex@example.com')! },
		);
		const auth = { authorization: `Bearer ${String(signedIn.headers['x-session-token'])}` };
		await call('POST', '/api/account/households', auth, { name: 'The Kims', yourName: 'Alex' });
		expect((await call('POST', '/api/account/google/link')).statusCode).toBe(401);
		const newLink = async () => {
			const url = new URL(JSON.parse((await call('POST', '/api/account/google/link', auth)).body).url);
			expect(url.pathname).toBe('/api/account/google/connect');
			return url.pathname + url.search;
		};
		// The sheet has no cookie and no token: the link sends it to Google, with a cookie for this connection.
		const sheet = async () => {
			const link = await newLink();
			const start = await inject(server.handle, { url: link });
			expect(start.statusCode).toBe(302);
			// A link works once.
			expect((await inject(server.handle, { url: link })).body).toMatch(/took too long/);
			return {
				state: new URL(String(start.headers.location)).searchParams.get('state')!,
				cookie: String(start.headers['set-cookie']).split(';')[0],
			};
		};

		// Another browser with the state can't finish it.
		const first = await sheet();
		expect(first.cookie).toMatch(/^google_connect=/);
		const other = await inject(server.handle, { url: `/api/account/google/callback?code=c&state=${first.state}` });
		expect(other.body).toMatch(/took too long/);
		expect(connected).toEqual([]);

		// The sheet can, and ends on a page saying to tap Done.
		const { state, cookie } = await sheet();
		const done = await inject(server.handle, {
			url: `/api/account/google/callback?code=c2&state=${state}`,
			headers: { cookie },
		});
		expect(done.statusCode).toBe(200);
		expect(done.headers['content-type']).toMatch(/text\/html/);
		expect(done.body).toMatch(/Google Calendar connected/);
		expect(connected).toEqual([expect.objectContaining({ account: 'alex@gmail.com', refreshToken: 'refresh-c2' })]);
	});
});

describe('a Cooking together link', () => {
	const soup = {
		title: 'Soup',
		servings: 4,
		totalMinutes: 30,
		activeMinutes: 10,
		ingredients: [{ group: null, amount: 1, unit: null, item: 'onion' }],
		steps: ['Chop.', 'Simmer.'],
		notes: null,
		prepAhead: [],
		proteins: [],
		vegetables: [],
		types: [],
		meal: 'dinner',
		sourceUrl: null,
	};
	const progress = { startedAt: 1, prepped: [0], steps: [], timers: [], doneAt: null };

	it('opens the recipe for anyone with it, and nothing else of the family', async () => {
		const phone = await guardian();
		const household = (await phone.get('/api/auth/status')).body.household.id;
		const recipe = (await phone.post('/api/recipes', { recipe: soup, images: [], cover: null })).body;
		const { secret } = (await phone.post(`/api/recipes/${recipe.id}/cook`)).body.room;
		const link = `/api/cook/${household}/${secret}`;

		// Someone with the link, not signed in: the recipe and who's cooking, and they can join.
		const grandma = device();
		const opened = await grandma.get(link);
		expect(opened.status).toBe(200);
		expect(opened.body).toMatchObject({ recipe: { title: 'Soup', steps: ['Chop.', 'Simmer.'] }, people: [] });
		const joined = await grandma.put(`${link}/me`, { cookId: 'grandma-phone', name: 'Grandma', progress });
		expect(joined.body.people).toMatchObject([{ name: 'Grandma', memberId: null, progress: { prepped: [0] } }]);
		expect((await grandma.get(`${link}/live`)).body.people).toHaveLength(1);

		// Nothing else: the family's data, a made-up link, or a way round the address.
		expect((await grandma.get('/api/recipes')).status).toBe(401);
		expect((await grandma.get('/api/members')).status).toBe(401);
		expect((await grandma.get(`/api/cook/${household}/${'x'.repeat(32)}`)).status).toBe(404);
		expect((await grandma.get(`${link}/../../../members`)).status).toBe(401);
		expect((await grandma.get(`${link}/nope`)).status).toBe(401);
		expect((await grandma.get(`/api/cook/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/${secret}`)).status).toBe(
			404,
		);

		// From before the codes: the recipe's read-only link instead.
		expect((await grandma.get(`${link}/share`)).body.share.secret).toMatch(/^[A-Za-z0-9_-]{32}$/);

		// Someone in the family, signed in: shown as themselves.
		const mine = await phone.put(`${link}/me`, { cookId: 'alex-phone', name: 'whoever', progress });
		expect(mine.body.people[1]).toMatchObject({ name: 'Alex', memberId: expect.any(String) });

		// Ended: the link stops working.
		await phone.del(`/api/recipes/${recipe.id}/cook`);
		expect((await grandma.get(link)).status).toBe(404);
	});

	it('opens a recipe’s read-only link for anyone, and lets them cook along with the code', async () => {
		const phone = await guardian();
		const household = (await phone.get('/api/auth/status')).body.household.id;
		const recipe = (await phone.post('/api/recipes', { recipe: soup, images: [], cover: null })).body;
		const { secret } = (await phone.post(`/api/recipes/${recipe.id}/share`)).body.share;
		const link = `/api/share/${household}/${secret}`;

		const grandma = device();
		const opened = await grandma.get(link);
		expect(opened.status).toBe(200);
		expect(opened.body).toMatchObject({ recipe: { title: 'Soup' }, cooking: false });

		// With the code of the cooking: the cooking's own secret, to cook along.
		const { code, secret: cook } = (await phone.post(`/api/recipes/${recipe.id}/cook`)).body.room;
		expect((await grandma.post(`${link}/join`, { code })).body).toEqual({ cook });
		expect((await grandma.get(`/api/cook/${household}/${cook}`)).status).toBe(200);

		// Nothing else of the family's, a made-up link, or a way round the address.
		expect((await grandma.get(`/api/share/${household}/${'x'.repeat(32)}`)).status).toBe(404);
		expect((await grandma.get(`${link}/../../../members`)).status).toBe(401);
		expect((await grandma.get(`${link}/nope`)).status).toBe(401);
		expect((await grandma.get(`/api/share/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/${secret}`)).status).toBe(
			404,
		);
		// The family's side of it needs signing in.
		expect((await grandma.post(`/api/recipes/${recipe.id}/share`)).status).toBe(401);
	});
});

describe('limits a stranger can’t dodge', () => {
	it('caps sign-in codes per address and per device, whatever address a request claims', async () => {
		const front = buildServer(
			accounts,
			householdRegistry(() => null as never),
			{
				dataDir: dir,
				logger: false,
				sendCode: async () => {},
				trustProxy: oneHop,
			},
		);
		await front.app.ready();
		// Through Fly's proxy: it adds the real address last; anything before it was made up by the caller.
		const start = (email: string, claimed: string) =>
			inject(front.handle, {
				method: 'POST',
				url: '/api/account/email/start',
				payload: { email },
				headers: { 'x-forwarded-for': `${claimed}, 203.0.113.7` },
			});
		const answers = [];
		for (let i = 0; i < 11; i++) answers.push((await start(`person${i}@example.com`, `10.0.0.${i}`)).statusCode);
		expect(answers.slice(0, 10).every((s) => s === 200)).toBe(true);
		expect(answers[10]).toBe(429);
		await front.close();
	});

	it("on Fly, counts each caller by the address Fly gives, not by Fly's own servers", async () => {
		const front = buildServer(
			accounts,
			householdRegistry(() => null as never),
			{
				dataDir: dir,
				logger: false,
				sendCode: async () => {},
				trustProxy: oneHop,
				clientIpHeader: 'fly-client-ip',
			},
		);
		await front.app.ready();
		// Every request comes through the same Fly server; each caller has its own Fly-Client-IP.
		const start = (email: string, caller: string) =>
			inject(front.handle, {
				method: 'POST',
				url: '/api/account/email/start',
				payload: { email },
				headers: { 'x-forwarded-for': `made-up, 2a09:8280:1::207:ef59:0`, 'fly-client-ip': caller },
			});
		// Ten callers asking once each don't add up to one device's limit...
		for (let i = 0; i < 12; i++) expect((await start(`p${i}@example.com`, `203.0.113.${i}`)).statusCode).toBe(200);
		// ...but one caller asking eleven times does.
		const one = [];
		for (let i = 0; i < 11; i++) one.push((await start(`q${i}@example.com`, '198.51.100.9')).statusCode);
		expect(one.at(-1)).toBe(429);
		await front.close();
	});

	it('stops guessing codes from one device after five wrong ones, across addresses', async () => {
		const phone = device();
		for (let i = 0; i < 5; i++) {
			await phone.post('/api/account/email/start', { email: `guess${i}@example.com` });
			expect(
				(await phone.post('/api/account/email/verify', { email: `guess${i}@example.com`, code: '000000' })).status,
			).toBe(401);
		}
		await phone.post('/api/account/email/start', { email: 'guess9@example.com' });
		const sixth = await phone.post('/api/account/email/verify', {
			email: 'guess9@example.com',
			code: codes.get('guess9@example.com')!,
		});
		expect(sixth.status).toBe(429);
	});
});

describe('what browsers are told', () => {
	it('to stay on https, never frame Sprig, never guess a file is a page, and run only its own scripts', async () => {
		const res = await inject(server.handle, { url: '/api/auth/status', headers: { 'x-forwarded-proto': 'https' } });
		expect(res.headers['strict-transport-security']).toMatch(/max-age=31536000/);
		expect(res.headers['x-frame-options']).toBe('DENY');
		expect(res.headers['x-content-type-options']).toBe('nosniff');
		const csp = String(res.headers['content-security-policy']);
		expect(csp).toContain("frame-ancestors 'none'");
		expect(csp).toContain("object-src 'none'");
		expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
	});
});

/**
 * A pretend phone with a passkey: a real P-256 key pair, answering the way a device does (its
 * signatures checked by the real library), so a test can save one and sign in with it.
 */
function phoneWithPasskey(rpID = 'sprig.test', origin = 'https://sprig.test') {
	const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const jwk = publicKey.export({ format: 'jwk' });
	const credentialId = randomBytes(16);
	const id = credentialId.toString('base64url');
	const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
	const rpIdHash = createHash('sha256').update(rpID).digest();
	const u32 = (n: number) => Buffer.from([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
	const clientData = (type: string, challenge: string) =>
		Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
	let counter = 0;
	let userHandle = '';
	return {
		id,
		/** Answers "save a passkey" (options from /register/options). */
		save(options: { challenge: string; user: { id: string } }) {
			userHandle = options.user.id;
			const cose = new Map<number, number | Uint8Array>([
				[1, 2],
				[3, -7],
				[-1, 1],
				[-2, new Uint8Array(Buffer.from(jwk.x!, 'base64url'))],
				[-3, new Uint8Array(Buffer.from(jwk.y!, 'base64url'))],
			]);
			// Flags: user present, user verified, a new key follows.
			const authData = Buffer.concat([
				rpIdHash,
				Buffer.from([0x45]),
				u32(counter),
				Buffer.alloc(16),
				Buffer.from([0, credentialId.length]),
				credentialId,
				Buffer.from(isoCBOR.encode(cose)),
			]);
			const attestation = isoCBOR.encode(
				new Map<string, unknown>([
					['fmt', 'none'],
					['attStmt', new Map()],
					['authData', new Uint8Array(authData)],
				]) as never,
			);
			return {
				id,
				rawId: id,
				type: 'public-key',
				clientExtensionResults: {},
				response: {
					clientDataJSON: b64(clientData('webauthn.create', options.challenge)),
					attestationObject: b64(attestation),
					transports: ['internal'],
				},
			};
		},
		/** Answers "sign in" (options from /signin/options), counting up as a device does. */
		signIn(options: { challenge: string }, { as = id, count = ++counter } = {}) {
			const authData = Buffer.concat([rpIdHash, Buffer.from([0x05]), u32(count)]);
			const data = clientData('webauthn.get', options.challenge);
			const signature = sign(
				'sha256',
				Buffer.concat([authData, createHash('sha256').update(data).digest()]),
				privateKey,
			);
			return {
				id: as,
				rawId: as,
				type: 'public-key',
				clientExtensionResults: {},
				response: {
					clientDataJSON: b64(data),
					authenticatorData: b64(authData),
					signature: b64(signature),
					userHandle,
				},
			};
		},
	};
}

describe('passkeys', () => {
	async function saved() {
		const pat = device();
		await pat.signIn('pat@example.com');
		await pat.post('/api/account/households', { name: 'Pats', yourName: 'Pat' });
		const phone = phoneWithPasskey();
		const options = (await pat.post('/api/account/passkeys/register/options')).body;
		const res = await pat.post('/api/account/passkeys/register/verify', { response: phone.save(options) });
		return { pat, phone, res };
	}
	const signInWith = async (phone: ReturnType<typeof phoneWithPasskey>, how?: { as?: string; count?: number }) => {
		const d = device();
		const { id, options } = (await d.post('/api/account/passkeys/signin/options')).body;
		return {
			d,
			res: await d.post('/api/account/passkeys/signin/verify', { id, response: phone.signIn(options, how) }),
		};
	};

	it('saves one for a signed-in person and lists it', async () => {
		const { pat, phone, res } = await saved();
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ id: phone.id, lastUsed: null });
		expect((await pat.get('/api/account/passkeys')).body).toHaveLength(1);
		expect((await device().post('/api/account/passkeys/register/options')).status).toBe(401);
		expect((await pat.get('/api/account/config')).body).toMatchObject({ passkeys: true });
	});

	it('signs in with it, signed out, into their household', async () => {
		const { phone } = await saved();
		const { d, res } = await signInWith(phone);
		expect(res.status).toBe(200);
		expect(res.body).toMatchObject({ household: { name: 'Pats' }, role: 'guardian' });
		expect((await d.get('/api/members')).status).toBe(200);
	});

	it('tells Apple the iPhone app may use its passkeys', async () => {
		const res = await inject(server.handle, { url: '/.well-known/apple-app-site-association' });
		expect(res.statusCode).toBe(200);
		expect(res.headers['content-type']).toMatch(/^application\/json/);
		expect(JSON.parse(res.body)).toEqual({ webcredentials: { apps: ['9B83U78PDK.com.sprigfamily.app'] } });
	});

	it('gives the iPhone app its session token when it signs in with a passkey', async () => {
		const { phone } = await saved();
		const headers = { origin: 'capacitor://localhost' };
		const asked = await inject(server.handle, { method: 'POST', url: '/api/account/passkeys/signin/options', headers });
		const { id, options } = JSON.parse(asked.body);
		const res = await inject(server.handle, {
			method: 'POST',
			url: '/api/account/passkeys/signin/verify',
			headers,
			payload: { id, response: phone.signIn(options) },
		});
		expect(res.statusCode).toBe(200);
		const token = String(res.headers['x-session-token']);
		expect(token).toBeTruthy();
		// Its web view names no browser: Settings calls it the Sprig app, the device and a passkey saved there.
		const auth = { ...headers, authorization: `Bearer ${token}` };
		const mine = await inject(server.handle, { url: '/api/account/household', headers: auth });
		const devices = (JSON.parse(mine.body) as { devices: { label: string; thisDevice: boolean }[] }).devices;
		expect(devices.find((d) => d.thisDevice)?.label).toBe('Device · Sprig app');
		const more = phoneWithPasskey();
		const ask = await inject(server.handle, {
			method: 'POST',
			url: '/api/account/passkeys/register/options',
			headers: auth,
		});
		const add = await inject(server.handle, {
			method: 'POST',
			url: '/api/account/passkeys/register/verify',
			headers: { ...auth, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15' },
			payload: { response: more.save(JSON.parse(ask.body)) },
		});
		expect(JSON.parse(add.body)).toMatchObject({ device: 'iPhone · Sprig app' });
	});

	it("refuses a passkey Sprig doesn't know, a copied one that falls behind, and a used challenge", async () => {
		const { phone } = await saved();
		expect((await signInWith(phoneWithPasskey())).res.status).toBe(401);
		expect((await signInWith(phone)).res.status).toBe(200);
		// A copy of the key still counting from before: its count isn't ahead of the last one seen.
		expect((await signInWith(phone, { count: 1 })).res.status).toBe(401);
		// The same challenge twice.
		const d = device();
		const { id, options } = (await d.post('/api/account/passkeys/signin/options')).body;
		expect((await d.post('/api/account/passkeys/signin/verify', { id, response: phone.signIn(options) })).status).toBe(
			200,
		);
		expect((await d.post('/api/account/passkeys/signin/verify', { id, response: phone.signIn(options) })).status).toBe(
			400,
		);
	});

	it('removes one, after which it no longer signs in', async () => {
		const { pat, phone } = await saved();
		expect((await device().del(`/api/account/passkeys/${phone.id}`)).status).toBe(401);
		expect((await pat.del(`/api/account/passkeys/${phone.id}`)).status).toBe(204);
		expect((await pat.get('/api/account/passkeys')).body).toEqual([]);
		expect((await signInWith(phone)).res.status).toBe(401);
	});

	it("isn't offered to the demo", async () => {
		const visitor = device();
		await visitor.post('/api/account/demo');
		expect((await visitor.post('/api/account/passkeys/register/options')).status).toBe(403);
	});
});
