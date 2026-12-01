import { lookup } from 'node:dns/promises';
import { lookup as lookupCallback, type LookupAddress } from 'node:dns';
import { Agent, fetch as undiciFetch } from 'undici';
import { isIP } from 'node:net';
import { Plain } from './aiProblem.ts';

// Reading a link someone gave: a recipe's page (recipes.ts) or an app's calendar (calendarApps.ts). Only
// ordinary public addresses, and only so much of them.

/** The site answered, but not with the page (404, 500). */
export class BadAnswer extends Plain {}

/**
 * No reaching into the home network, Fly's private network or the server itself through a link: loopback,
 * private, link-local, shared (carrier) and reserved addresses, and IPv6's own kinds and IPv4 wrapped in it.
 */
export function privateAddress(ip: string): boolean {
	if (isIP(ip) === 6) {
		const v = ip.toLowerCase();
		// IPv4 inside IPv6 (::ffff:10.0.0.1, ::10.0.0.1, 64:ff9b::10.0.0.1): judged as the IPv4 it is.
		const inner = /(?:^::(?:ffff:)?|^64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/.exec(v)?.[1];
		if (inner) return privateAddress(inner);
		const first = parseInt(v.split(':')[0] || '0', 16);
		return (
			v === '::' ||
			v === '::1' ||
			v.startsWith('::ffff:') ||
			(first & 0xfe00) === 0xfc00 || // fc00::/7, unique local (Fly's fdaa:: too)
			(first & 0xffc0) === 0xfe80 || // fe80::/10, link-local
			(first & 0xff00) === 0xff00 // multicast
		);
	}
	const [a, b] = ip.split('.').map(Number);
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 0) ||
		(a === 192 && b === 168) ||
		(a === 198 && (b === 18 || b === 19)) ||
		a >= 224
	);
}

/** The page at a link, if it's an ordinary public web page; else why not. */
export type Resolve = (host: string) => Promise<{ address: string }[]>;
export const dnsResolve: Resolve = (host) => lookup(host, { all: true });

/**
 * Fetching for real: the address is checked again as the connection is made, so a site can't pass the
 * check with a public address and then connect to a private one (DNS rebinding).
 */
const publicOnly = new Agent({
	connect: {
		lookup: (host, options, done) =>
			lookupCallback(host, { ...options, all: true }, (err, addresses) => {
				if (err) return done(err, '', 0);
				const list = addresses as unknown as LookupAddress[];
				const bad = list.find((a) => privateAddress(a.address));
				if (bad || !list.length) return done(new Plain('That link isn’t a public web page'), '', 0);
				if (options.all) return (done as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
				done(null, list[0].address, list[0].family);
			}),
	},
});
export const publicFetch = ((url: URL, init: RequestInit) =>
	undiciFetch(url, { ...(init as object), dispatcher: publicOnly })) as unknown as typeof fetch;

/** Redirects followed, each checked like the first. */
const MAX_HOPS = 5;

export async function fetchPublic(
	url: string,
	fetchImpl: typeof fetch,
	maxBytes: number,
	resolve: Resolve,
	agent = 'Mozilla/5.0 (Sprig recipe reader)',
) {
	let u = new URL(url);
	for (let hop = 0; ; hop++) {
		if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Plain('That link isn’t a web page');
		const host = u.hostname.replace(/^\[|\]$/g, '');
		const addresses = isIP(host) ? [{ address: host }] : await resolve(host).catch(() => []);
		if (!addresses.length) throw new Plain('Couldn’t find that website');
		if (addresses.some((a) => privateAddress(a.address))) throw new Plain('That link isn’t a public web page');
		const res = await fetchImpl(u, {
			headers: { 'user-agent': agent },
			redirect: 'manual',
			signal: AbortSignal.timeout(15_000),
		}).catch((err: Error & { cause?: Error }) => {
			// Refused as it connected (publicOnly), or the site couldn't be reached.
			throw err.cause instanceof Plain
				? err.cause
				: new Plain(
						err.name === 'TimeoutError' ? 'That website took too long to answer' : 'Couldn’t reach that website',
					);
		});
		const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
		if (next) {
			await res.body?.cancel().catch(() => {});
			if (hop >= MAX_HOPS) throw new Plain('That link goes round in circles');
			u = new URL(next, u);
			continue;
		}
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			throw new BadAnswer(`The page answered ${res.status}`);
		}
		return { body: await capped(res, maxBytes), type: res.headers.get('content-type') ?? '' };
	}
}

/** The answer's body, given up on as soon as it's bigger than `maxBytes` (not read whole first). */
async function capped(res: Response, maxBytes: number) {
	if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
		await res.body?.cancel().catch(() => {});
		throw new Plain('That page is too big to read');
	}
	const chunks: Buffer[] = [];
	let size = 0;
	const reader = res.body?.getReader();
	while (reader) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.length;
		if (size > maxBytes) {
			await reader.cancel().catch(() => {});
			throw new Plain('That page is too big to read');
		}
		chunks.push(Buffer.from(value));
	}
	return Buffer.concat(chunks);
}
