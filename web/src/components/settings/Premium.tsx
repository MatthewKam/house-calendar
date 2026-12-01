import { useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PRODUCTS, isYearly, type PlanNow, type Subscription } from '../../../../shared/plans.ts';
import { problemText } from '../../lib/api';
import { canBuy, SITE_PAGE, store } from '../../lib/native';
import { useAuthStatus } from '../../lib/queries';
import { buyPremium, restorePremium } from '../../lib/usePurchases';
import GrownUpPin from '../account/GrownUpPin';
import { Button } from '../ui/Button';
import Problem from '../ui/Problem';
import s from './styles/Plan.module.css';

/** Apple's standard terms, which Sprig's subscription is under. */
const TERMS = 'https://www.apple.com/legal/internet-services/itunes/dev/stdeula/';

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'long' });
function subscriptionText(sub: Subscription) {
	const what = isYearly(sub.product) ? 'Premium, paid yearly.' : 'Premium, paid monthly.';
	if (sub.paymentProblem)
		return `${what} Apple couldn't take the last payment and is trying again. Check how you pay in your Apple account.`;
	return `${what} ${sub.renews ? `Renews ${day(sub.until)}.` : `Ends ${day(sub.until)}: it won't renew.`}`;
}

/**
 * Buying Premium, or the one there is. Only a guardian on their own device, after their PIN; in the iPhone app
 * (elsewhere it says where). A purchase is for the whole household.
 */
export default function Premium({ now }: { now: PlanNow }) {
	const auth = useAuthStatus().data;
	const qc = useQueryClient();
	const own = !!auth?.signedIn && auth.kind === 'user' && auth.role === 'guardian' && !auth.wallMode && !auth.demo;
	const here = own && canBuy();
	const products = useQuery({
		queryKey: ['storeProducts'],
		queryFn: () => store.products({ ids: PRODUCTS }).then((r) => r.products),
		enabled: here && now.plan === 'free',
		staleTime: 3_600_000,
	});
	const [asking, setAsking] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [said, setSaid] = useState<string | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	const sub = now.subscription;

	async function run(what: () => Promise<string | null>) {
		setBusy(true);
		setSaid(null);
		setProblem(null);
		try {
			setSaid(await what());
		} catch (err) {
			setProblem(problemText(err));
		} finally {
			setBusy(false);
			void qc.invalidateQueries({ queryKey: ['plan'] });
		}
	}
	const buy = (id: string) =>
		run(async () => {
			const got = await buyPremium(id, auth!.signedIn ? auth!.household!.id : '');
			if (got === 'pending') return 'Waiting for it to be approved. Premium turns on by itself once it is.';
			return got === 'bought' ? "Thank you! Your family's on Premium." : null;
		});
	const restore = () =>
		run(async () => {
			const got = await restorePremium();
			if (got === 'canceled') return null;
			return got ? "Restored: your family's on Premium." : 'This Apple account has no Sprig Premium to restore.';
		});

	if (!own) return sub ? <p className={s.note}>{subscriptionText(sub)}</p> : null;
	return (
		<div className={s.premium}>
			{sub ? (
				<p className={s.said}>{subscriptionText(sub)}</p>
			) : (
				now.why && <p className={s.said}>Your family has Premium, with nothing to pay.</p>
			)}
			{sub && here && (
				<Button disabled={busy} onClick={() => void store.manage().catch(() => {})}>
					Manage subscription
				</Button>
			)}
			{sub && !here && (
				<p className={s.note}>
					Whoever bought it can change or cancel it on their iPhone: Settings → their name → Subscriptions.
				</p>
			)}
			{now.plan === 'free' && !here && (
				<p className={s.note}>Premium is bought in the Sprig app on an iPhone or iPad, and then works everywhere.</p>
			)}
			{now.plan === 'free' && here && (
				<>
					{products.isError || products.data?.length === 0 ? (
						<Problem
							message="The App Store's prices couldn't be loaded just now."
							onRetry={() => void products.refetch()}
						/>
					) : (
						products.data?.map((p) => (
							<Button
								key={p.id}
								variant={isYearly(p.id) ? 'secondary' : 'primary'}
								block
								disabled={busy}
								onClick={() => (auth.hasPin ? setAsking(p.id) : void buy(p.id))}
							>
								{p.price} a {isYearly(p.id) ? 'year' : 'month'}
							</Button>
						))
					)}
					<Button variant="link" size="sm" disabled={busy} onClick={() => void restore()}>
						Restore purchases
					</Button>
					<p className={s.note}>
						Sprig Premium, for your whole household. Charged to your Apple account, and renews by itself each month or
						year at the price shown until you cancel, at least a day before it renews, in Manage subscription. If it
						ends, nothing is deleted: you keep what's there, with Free's limits for adding more.{' '}
						<a href={TERMS} target="_blank" rel="noreferrer">
							Terms
						</a>{' '}
						·{' '}
						<a href={SITE_PAGE('/privacy')} target="_blank" rel="noreferrer">
							Privacy
						</a>
					</p>
				</>
			)}
			{said && (
				<p className={s.said} role="status">
					{said}
				</p>
			)}
			{problem && <Problem message={problem} />}
			{/* On the page itself, so a sheet it's opened from doesn't cut it to its size. */}
			{asking &&
				createPortal(
					<GrownUpPin
						title="Grown-ups only"
						body="Enter your PIN to go on to the App Store."
						okLabel="Continue"
						onClose={() => setAsking(null)}
						onOk={() => {
							const id = asking;
							setAsking(null);
							void buy(id);
						}}
					/>,
					document.body,
				)}
		</div>
	);
}
