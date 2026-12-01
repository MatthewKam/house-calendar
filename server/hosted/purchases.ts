import type { FastifyInstance } from 'fastify';
import { AppleBusy } from '../purchases.ts';
import { windowLimit, type ServerOptions, type Sessions } from './session.ts';

// Premium bought through Apple (purchases.ts): the app sending a purchase, and Apple telling us of what happens to it.

const signed = { type: 'string', minLength: 20, maxLength: 20_000 };

export function purchaseRoutes(app: FastifyInstance, x: Sessions, opts: ServerOptions) {
	const store = opts.purchases;
	const perDevice = windowLimit(30, 60_000);
	const fromApple = windowLimit(1200, 60_000);

	// A guardian, on their own device: not the wall, a kid's device (unlocked or not), or wall mode.
	app.post<{ Body: { signed: string; restore?: boolean } }>(
		'/api/account/premium',
		{
			bodyLimit: 32_768,
			schema: {
				body: { type: 'object', required: ['signed'], properties: { signed, restore: { type: 'boolean' } } },
			},
		},
		async (req, reply) => {
			if (!store) return reply.code(404).send({ error: 'Not found' });
			const s = x.sessionOf(req);
			const c = s && x.contextOf(s);
			if (!s || !c?.household) return reply.code(401).send({ error: 'Sign in first' });
			if (s.kind !== 'user' || c.role !== 'guardian')
				return reply.code(403).send({ error: 'A guardian can do this on their own phone' });
			if (!perDevice.take(s.token_hash)) return reply.code(429).send({ error: 'One moment: try again in a minute.' });
			let transaction;
			try {
				transaction = await store.apple.transaction(req.body.signed);
			} catch (err) {
				req.log.warn({ err }, 'a purchase was not believed');
				return err instanceof AppleBusy
					? reply.code(503).send({ error: "Couldn't check that with Apple just now. Try again in a moment." })
					: reply.code(400).send({ error: "That purchase couldn't be checked." });
			}
			const took = store.kept.claim(transaction, c.household.id, !!req.body.restore);
			if (took.ok) return { ok: true };
			return took.why === 'another household'
				? reply.code(409).send({
						error: "That subscription is another household's in Sprig. Restore purchases moves it to this one.",
					})
				: reply.code(400).send({ error: "That isn't a Sprig Premium subscription." });
		},
	);

	// Apple's server. Not signed in, so nothing in it is believed until its signature is checked. Answered 503 when
	// that couldn't be done now (Apple sends it again), and 200 for what isn't ours to keep (it would keep on).
	app.post<{ Body: { signedPayload: string } }>(
		'/api/account/apple-notify',
		{
			bodyLimit: 65_536,
			schema: {
				body: {
					type: 'object',
					required: ['signedPayload'],
					properties: { signedPayload: { type: 'string', minLength: 20, maxLength: 60_000 } },
				},
			},
		},
		async (req, reply) => {
			if (!store) return reply.code(404).send({ error: 'Not found' });
			if (!fromApple.take('all')) return reply.code(503).send({ error: 'Busy' });
			try {
				const took = store.kept.told(await store.apple.notification(req.body.signedPayload));
				if (!took.ok) req.log.info({ why: took.why }, "Apple's word of a subscription we don't know");
				return { ok: true };
			} catch (err) {
				req.log.warn({ err }, "Apple's word of a subscription was not believed");
				return reply.code(err instanceof AppleBusy ? 503 : 400).send({ error: 'Not accepted' });
			}
		},
	);
}
