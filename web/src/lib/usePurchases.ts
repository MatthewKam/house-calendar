import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, SprigError } from './api';
import { canBuy, store, type StorePurchase } from './native';

/** Sends a purchase to the server, then tells Apple it's been taken. */
async function send(p: StorePurchase, restore = false) {
	await api.premiumBought(p.signed, restore);
	await store.finish({ id: p.id });
}

/** Every purchase the server hasn't kept yet: one interrupted, approved since, or renewed. Failing is fine: next time. */
async function sendUnfinished() {
	const { purchases } = await store.unfinished();
	let sent = 0;
	for (const p of purchases)
		await send(p).then(
			() => sent++,
			() => {},
		);
	return sent;
}

/** While a guardian is signed in on their own iPhone: sends what Apple has for us as the app opens, and as it comes. */
export function useSendPurchases(on: boolean) {
	const qc = useQueryClient();
	useEffect(() => {
		if (!on || !canBuy()) return;
		let stopped = false;
		const go = () =>
			void sendUnfinished().then(
				(n) => n && !stopped && void qc.invalidateQueries({ queryKey: ['plan'] }),
				() => {},
			);
		go();
		const listening = store.addListener('changed', go);
		listening.catch(() => {});
		return () => {
			stopped = true;
			listening.then((l) => l.remove()).catch(() => {});
		};
	}, [on, qc]);
}

/** Buys one for this household; "pending" while someone has to approve it, "canceled" when they closed Apple's sheet. */
export async function buyPremium(id: string, household: string): Promise<'bought' | 'pending' | 'canceled'> {
	let got;
	try {
		got = await store.buy({ id, household });
	} catch {
		throw new SprigError("The purchase didn't go through. Try again in a moment.");
	}
	if (got.status !== 'bought' || !got.signed || !got.id) return got.status;
	try {
		await send({ id: got.id, signed: got.signed });
	} catch (err) {
		// This Apple account's subscription is another household's: said as it is.
		if (/another household/.test((err as Error).message)) throw err;
		throw new SprigError(
			"Apple took your purchase, but Sprig couldn't be told just now. Premium turns on by itself the next time you open Sprig.",
		);
	}
	return 'bought';
}

/** Premium this Apple account already has, for this household; false when it has none. */
export async function restorePremium(): Promise<boolean | 'canceled'> {
	let got;
	try {
		got = await store.restore();
	} catch (err) {
		if ((err as { code?: string }).code === 'canceled') return 'canceled';
		throw new SprigError("The App Store couldn't be reached. Try again in a moment.");
	}
	for (const p of got.purchases) await send(p, true);
	return got.purchases.length > 0;
}
