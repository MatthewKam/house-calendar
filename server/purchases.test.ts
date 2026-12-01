import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { join } from 'node:path';
import type { JWSRenewalInfoDecodedPayload, JWSTransactionDecodedPayload } from '@apple/app-store-server-library';
import { openAccounts } from './accounts.ts';
import { appleStore, askAfterDue, purchases, type Told } from './purchases.ts';

const DAY = 86_400_000;
const T0 = Date.parse('2026-12-01T12:00:00Z');
const MONTHLY = 'com.sprigfamily.app.premium.monthly';
const YEARLY = 'com.sprigfamily.app.premium.yearly';

function setup() {
	const accounts = openAccounts(':memory:');
	for (const id of ['h1', 'h2'])
		accounts.prepare(`INSERT INTO households (id, name, db_file, photos_dir) VALUES (?, 'x', '', '')`).run(id);
	let at = T0;
	const p = purchases(accounts, () => at);
	return { accounts, p, setAt: (days: number) => (at = T0 + days * DAY) };
}
/** The nth month's transaction. */
const month = (n: number, over: Partial<JWSTransactionDecodedPayload> = {}): JWSTransactionDecodedPayload => ({
	originalTransactionId: 'o',
	transactionId: `t${n}`,
	productId: MONTHLY,
	environment: 'Production',
	purchaseDate: T0 + n * 30 * DAY,
	expiresDate: T0 + (n + 1) * 30 * DAY,
	signedDate: T0 + n * 30 * DAY,
	appAccountToken: 'h1',
	...over,
});
const renewal = (at: number, over: Partial<JWSRenewalInfoDecodedPayload> = {}): JWSRenewalInfoDecodedPayload => ({
	originalTransactionId: 'o',
	autoRenewStatus: 1,
	signedDate: T0 + at * DAY,
	...over,
});

describe('a subscription', () => {
	it('gives Premium until it ends, with a day for a renewal to be heard of', () => {
		const { p, setAt } = setup();
		p.claim(month(0), 'h1', false);
		expect(p.of('h1')).toEqual({
			product: MONTHLY,
			until: new Date(T0 + 30 * DAY).toISOString(),
			renews: true,
			paymentProblem: false,
		});
		expect(p.of('h2')).toBe(null);
		setAt(30.9);
		expect(p.of('h1')).not.toBe(null);
		setAt(31.1);
		expect(p.of('h1')).toBe(null);
	});

	it('goes on when it renews, and an older word arriving late changes nothing', () => {
		const { p, setAt } = setup();
		p.claim(month(0), 'h1', false);
		p.told({ transaction: month(1), renewal: renewal(30) });
		p.told({ transaction: month(0, { signedDate: T0 + 90 * DAY }) });
		setAt(59);
		expect(p.of('h1')?.until).toBe(new Date(T0 + 60 * DAY).toISOString());
	});

	it('ends on its day once canceled, and not before', () => {
		const { p, setAt } = setup();
		p.claim(month(0), 'h1', false);
		p.told({ renewal: renewal(5, { autoRenewStatus: 0 }) });
		p.told({ renewal: renewal(1) });
		expect(p.of('h1')?.renews).toBe(false);
		setAt(29.9);
		expect(p.of('h1')).not.toBe(null);
		setAt(30.1);
		expect(p.of('h1')).toBe(null);
	});

	it('ends at once when refunded, and comes back when that is undone', () => {
		const { p } = setup();
		p.claim(month(0), 'h1', false);
		p.told({ transaction: month(0, { revocationDate: T0 + 1, signedDate: T0 + 10 }) });
		expect(p.of('h1')).toBe(null);
		// The phone's own copy, from before the refund, doesn't bring it back.
		p.claim(month(0), 'h1', true);
		expect(p.of('h1')).toBe(null);
		p.told({ transaction: month(0, { signedDate: T0 + 20 }) });
		expect(p.of('h1')).not.toBe(null);
	});

	it("isn't ended by an earlier month's refund", () => {
		const { p, setAt } = setup();
		p.claim(month(1), 'h1', false);
		setAt(35);
		p.told({ transaction: month(0, { revocationDate: T0, signedDate: T0 + 34 * DAY }) });
		expect(p.of('h1')).not.toBe(null);
	});

	it('goes on through the time Apple gives to fix a payment, and says so', () => {
		const { p, setAt } = setup();
		p.claim(month(0), 'h1', false);
		p.told({
			renewal: renewal(30, { isInBillingRetryPeriod: true, gracePeriodExpiresDate: T0 + 46 * DAY }),
		});
		setAt(45);
		expect(p.of('h1')).toMatchObject({ paymentProblem: true });
		setAt(47.1);
		expect(p.of('h1')).toBe(null);
		p.told({ transaction: month(2), renewal: renewal(50) });
		expect(p.of('h1')).toMatchObject({ paymentProblem: false });
	});

	it('changes from monthly to yearly', () => {
		const { p, setAt } = setup();
		p.claim(month(0), 'h1', false);
		const yearly = month(0, {
			transactionId: 'y',
			productId: YEARLY,
			purchaseDate: T0 + 10 * DAY,
			expiresDate: T0 + 375 * DAY,
		});
		p.told({ transaction: yearly });
		p.told({ transaction: month(0, { isUpgraded: true, revocationDate: T0, signedDate: T0 + 11 * DAY }) });
		setAt(300);
		expect(p.of('h1')?.product).toBe(YEARLY);
	});

	it("isn't given by one that a change of plan has replaced", () => {
		const { p } = setup();
		expect(p.claim(month(0, { isUpgraded: true }), 'h1', true)).toEqual({ ok: false, why: 'not premium' });
		expect(p.of('h1')).toBe(null);
	});

	it('from the sandbox ends on time, and one with no household named (an offer code) is the device’s', () => {
		const { p, setAt } = setup();
		expect(p.claim(month(0, { environment: 'Sandbox', appAccountToken: undefined }), 'h2', false)).toEqual({
			ok: true,
		});
		expect(p.of('h2')).not.toBe(null);
		setAt(30.01);
		expect(p.of('h2')).toBe(null);
	});

	it('stays where it was restored to, whatever it was bought for, and goes with its household', () => {
		const { accounts, p } = setup();
		p.claim(month(0), 'h1', false);
		p.claim(month(0), 'h2', true);
		p.told({ transaction: month(1) });
		expect(p.of('h1')).toBe(null);
		expect(p.of('h2')).not.toBe(null);
		accounts.prepare(`DELETE FROM households WHERE id = 'h2'`).run();
		expect(accounts.prepare('SELECT * FROM subscriptions').all()).toEqual([]);
		expect(p.told({ transaction: month(2, { appAccountToken: 'h2' }) })).toEqual({ ok: false, why: 'unknown' });
	});

	it('is asked about when its renewal was never heard of', async () => {
		const { p, setAt } = setup();
		p.claim(month(0), 'h1', false);
		const asked: string[] = [];
		const no = () => Promise.reject(new Error('no'));
		const status = async (id: string): Promise<Told[]> => (asked.push(id), [{ transaction: month(1) }]);
		const ask = () => askAfterDue(p, { transaction: no, notification: no, status }, () => {});
		await ask();
		expect(asked).toEqual([]);
		setAt(32);
		await ask();
		expect(asked).toEqual(['o']);
		expect(p.of('h1')).not.toBe(null);
	});
});

describe("Apple's signature", () => {
	const apple = appleStore({ bundleId: 'com.sprigfamily.app', appId: 6835357587 });
	const root = readFileSync(join(import.meta.dirname, 'apple/AppleRootCA-G3.cer'));
	const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
	/** A transaction signed by someone who isn't Apple, saying it's from this server. */
	function forged(environment: string, header: object) {
		const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
		const body = `${part(header)}.${part({ ...month(0), bundleId: 'com.sprigfamily.app', environment })}`;
		return `${body}.${sign('sha256', Buffer.from(body), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
	}

	it("is checked against Apple's real root certificate", () => {
		expect(createHash('sha256').update(root).digest('hex')).toBe(
			'63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179',
		);
	});

	it.each(['Production', 'Sandbox', 'Xcode', 'LocalTesting', 'undefined'])(
		'is needed: one someone else signed is refused (%s)',
		async (environment) => {
			const x5c = Array(3).fill(root.toString('base64'));
			for (const header of [{ alg: 'ES256', x5c }, { alg: 'ES256', x5c: [] }, { alg: 'none' }]) {
				await expect(apple.transaction(forged(environment, header))).rejects.toThrow();
				await expect(apple.notification(forged(environment, header))).rejects.toThrow();
			}
		},
	);

	it('is needed: nonsense is refused', async () => {
		for (const s of ['x', 'a.b.c', `${part({})}.${part({})}.`]) await expect(apple.transaction(s)).rejects.toThrow();
	});
});
