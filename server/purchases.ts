import {
	AppStoreServerAPIClient,
	Environment,
	SignedDataVerifier,
	VerificationException,
	VerificationStatus,
	type JWSRenewalInfoDecodedPayload,
	type JWSTransactionDecodedPayload,
} from '@apple/app-store-server-library';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountsDB } from './accounts.ts';
import { PRODUCTS, type Product, type Subscription } from '../shared/plans.ts';

// Premium bought through Apple. A purchase counts only as Apple signed it: the app sends what the App Store gave
// it, Apple's server tells us of what happens after (renewed, canceled, refunded, payment failed:
// hosted/purchases.ts), and each is checked against Apple's own root certificate before it's believed. Kept per
// subscription: which household it's for, the product and its dates. Never a card, a price or an Apple account.

/** Apple couldn't be reached to finish checking: worth trying again. */
export class AppleBusy extends Error {}

export interface Told {
	transaction?: JWSTransactionDecodedPayload;
	renewal?: JWSRenewalInfoDecodedPayload;
}
/** What Apple signed, checked; each throws when it isn't Apple's, or isn't for Sprig. */
export interface Apple {
	transaction(signed: string): Promise<JWSTransactionDecodedPayload>;
	notification(signed: string): Promise<Told>;
	/** How a subscription stands now, asked of Apple; without its key, it can't be asked. */
	status?(originalId: string, environment: string): Promise<Told[]>;
}

export function appleStore(opts: {
	bundleId: string;
	/** The app's number in the App Store. */
	appId: number;
	/** An In-App Purchase key from App Store Connect, to ask Apple how a subscription stands. */
	key?: { key: string; keyId: string; issuerId: string };
}): Apple {
	const roots = [readFileSync(join(import.meta.dirname, 'apple/AppleRootCA-G3.cer'))];
	// Only Apple's two real servers: the library trusts Xcode's and local test ones without a signature. TestFlight
	// and App Review buy from the sandbox, so it counts too.
	const verifiers = new Map<string, SignedDataVerifier>(
		[Environment.PRODUCTION, Environment.SANDBOX].map((env) => [
			env,
			new SignedDataVerifier(roots, true, env, opts.bundleId, opts.appId),
		]),
	);
	/** Checks with the server it says it's from (the check then holds it to that). */
	async function check<T>(signed: string, how: (v: SignedDataVerifier) => Promise<T>): Promise<T> {
		const said = JSON.parse(Buffer.from(signed.split('.')[1] ?? '', 'base64url').toString('utf8')) as {
			environment?: string;
			data?: { environment?: string };
		};
		const verifier = verifiers.get(String(said.environment ?? said.data?.environment));
		if (!verifier) throw new Error("Not from Apple's App Store");
		try {
			return await how(verifier);
		} catch (err) {
			if (err instanceof VerificationException && err.status === VerificationStatus.RETRYABLE_VERIFICATION_FAILURE)
				throw new AppleBusy("Couldn't reach Apple to check it");
			throw err;
		}
	}
	const transaction = (signed: string) => check(signed, (v) => v.verifyAndDecodeTransaction(signed));
	const renewal = (signed: string) => check(signed, (v) => v.verifyAndDecodeRenewalInfo(signed));
	const { key } = opts;
	return {
		transaction,
		async notification(signed) {
			const { data } = await check(signed, (v) => v.verifyAndDecodeNotification(signed));
			return {
				transaction: data?.signedTransactionInfo ? await transaction(data.signedTransactionInfo) : undefined,
				renewal: data?.signedRenewalInfo ? await renewal(data.signedRenewalInfo) : undefined,
			};
		},
		status: key
			? async (originalId, environment) => {
					const env = environment === 'Production' ? Environment.PRODUCTION : Environment.SANDBOX;
					const api = new AppStoreServerAPIClient(
						key.key.replace(/\\n/g, '\n'),
						key.keyId,
						key.issuerId,
						opts.bundleId,
						env,
					);
					const all = (await api.getAllSubscriptionStatuses(originalId)).data ?? [];
					return Promise.all(
						all
							.flatMap((g) => g.lastTransactions ?? [])
							.filter((t) => t.originalTransactionId === originalId)
							.map(async (t) => ({
								transaction: t.signedTransactionInfo ? await transaction(t.signedTransactionInfo) : undefined,
								renewal: t.signedRenewalInfo ? await renewal(t.signedRenewalInfo) : undefined,
							})),
					);
				}
			: undefined,
	};
}

interface Row {
	original_id: string;
	household_id: string;
	transaction_id: string;
	product: string;
	environment: string;
	purchased_at: number;
	expires_at: number;
	signed_at: number;
	revoked: number;
	auto_renew: number;
	grace_until: number | null;
	retrying: number;
	renewal_signed_at: number;
}

/** A renewal Apple has made but not told us of yet mustn't end Premium for an hour: this long after, it still counts. */
const LATE_MS = 24 * 3_600_000;

export type Took = { ok: true } | { ok: false; why: 'not premium' | 'another household' | 'unknown' };

export function purchases(accounts: AccountsDB, now = () => Date.now()) {
	const get = accounts.prepare('SELECT * FROM subscriptions WHERE original_id = ?');
	const ofHousehold = accounts.prepare('SELECT * FROM subscriptions WHERE household_id = ?');
	const exists = accounts.prepare('SELECT 1 FROM households WHERE id = ?');

	const until = (r: Row) => Math.max(r.expires_at, r.grace_until ?? 0);
	const active = (r: Row) =>
		!r.revoked && until(r) + (r.auto_renew && r.environment === 'Production' ? LATE_MS : 0) > now();

	/** Writes a transaction over what's known, unless it's older: an earlier period, or the same one told before. */
	function write(t: JWSTransactionDecodedPayload, household: string) {
		const was = get.get(t.originalTransactionId) as Row | undefined;
		const at = t.purchaseDate!;
		const older =
			was && (at < was.purchased_at || (t.transactionId === was.transaction_id && (t.signedDate ?? 0) < was.signed_at));
		if (older) {
			accounts
				.prepare('UPDATE subscriptions SET household_id = ? WHERE original_id = ?')
				.run(household, was.original_id);
			return;
		}
		accounts
			.prepare(
				`INSERT INTO subscriptions (original_id, household_id, transaction_id, product, environment, purchased_at,
				   expires_at, signed_at, revoked)
				 VALUES (@original, @household, @id, @product, @environment, @at, @expires, @signed, @revoked)
				 ON CONFLICT (original_id) DO UPDATE SET household_id = @household, transaction_id = @id, product = @product,
				   environment = @environment, purchased_at = @at, expires_at = @expires, signed_at = @signed,
				   revoked = @revoked`,
			)
			.run({
				original: t.originalTransactionId,
				household,
				id: t.transactionId,
				product: t.productId,
				environment: t.environment,
				at,
				expires: t.expiresDate,
				signed: t.signedDate ?? 0,
				revoked: t.revocationDate ? 1 : 0,
			});
	}

	function writeRenewal(r: JWSRenewalInfoDecodedPayload) {
		accounts
			.prepare(
				`UPDATE subscriptions SET auto_renew = ?, grace_until = ?, retrying = ?, renewal_signed_at = ?
				 WHERE original_id = ? AND renewal_signed_at <= ?`,
			)
			.run(
				r.autoRenewStatus === 0 ? 0 : 1,
				r.gracePeriodExpiresDate ?? null,
				r.isInBillingRetryPeriod ? 1 : 0,
				r.signedDate ?? 0,
				r.originalTransactionId,
				r.signedDate ?? 0,
			);
	}

	/** A transaction for Premium, whole (one replaced by a change of plan is past: the new one counts). */
	const usable = (t: JWSTransactionDecodedPayload) =>
		!!t.originalTransactionId &&
		!!t.transactionId &&
		!!t.purchaseDate &&
		!!t.expiresDate &&
		!!t.environment &&
		!t.isUpgraded &&
		PRODUCTS.includes(t.productId as Product);

	return {
		/**
		 * A purchase the app sent, for the household it's signed in to. It's that household's when it was bought for
		 * it; another's moves here only when asked for (Restore), so one subscription is never two households'.
		 */
		claim(t: JWSTransactionDecodedPayload, household: string, restore: boolean): Took {
			if (!usable(t)) return { ok: false, why: 'not premium' };
			return accounts.transaction((): Took => {
				const was = get.get(t.originalTransactionId) as Row | undefined;
				const owner = was?.household_id ?? t.appAccountToken?.toLowerCase();
				// None said (an offer code redeemed in the App Store): this device's, so this household's.
				if (owner && owner !== household && !restore) return { ok: false, why: 'another household' };
				write(t, household);
				return { ok: true };
			})();
		},
		/** What Apple says happened. The household is the one it's known for, or the one it was bought for. */
		told({ transaction: t, renewal }: Told): Took {
			return accounts.transaction((): Took => {
				if (t && usable(t)) {
					const was = get.get(t.originalTransactionId) as Row | undefined;
					const household = was?.household_id ?? t.appAccountToken?.toLowerCase();
					if (!household || !exists.get(household)) return { ok: false, why: 'unknown' };
					write(t, household);
				}
				if (renewal?.originalTransactionId) writeRenewal(renewal);
				return { ok: true };
			})();
		},
		/** The subscription giving this household Premium now, if one is. */
		of(household: string): Subscription | null {
			const [row] = (ofHousehold.all(household) as Row[]).filter(active).sort((a, b) => until(b) - until(a));
			return row
				? {
						product: row.product as Product,
						until: new Date(until(row)).toISOString(),
						renews: row.auto_renew === 1,
						paymentProblem: row.retrying === 1,
					}
				: null;
		},
		/** Those that should have renewed by now (or soon will) in the last 60 days, to ask Apple about. */
		due(): { originalId: string; environment: string }[] {
			return accounts
				.prepare(
					`SELECT original_id AS originalId, environment FROM subscriptions
					 WHERE auto_renew = 1 AND revoked = 0 AND expires_at BETWEEN ? AND ?`,
				)
				.all(now() - 60 * 86_400_000, now() + 3_600_000) as { originalId: string; environment: string }[];
		},
	};
}
export type Purchases = ReturnType<typeof purchases>;

/** Asks Apple about each subscription that's due, in case its word of a renewal didn't reach us. */
export async function askAfterDue(p: Purchases, apple: Apple, failed: (err: unknown) => void) {
	if (!apple.status) return;
	for (const d of p.due()) {
		try {
			for (const told of await apple.status(d.originalId, d.environment)) p.told(told);
		} catch (err) {
			failed(err);
		}
	}
}
