/** A web address without what doesn't change the page: https or http, www, where it was shared from, #, a last /. */
function plain(url: string): string | null {
	try {
		const u = new URL(url.trim());
		const params = [...u.searchParams]
			.filter(([k]) => !/^(utm_.*|fbclid|gclid|igshid|mc_cid|mc_eid|epik)$/i.test(k))
			.map(([k, v]) => `${k}=${v}`)
			.sort();
		return [u.host.replace(/^www\./, ''), u.pathname.replace(/\/+$/, ''), params.join('&')].join('|');
	} catch {
		return null;
	}
}

/** The recipe that came from this link, if it's in the book already. */
export function fromLink<R extends { sourceUrl: string | null }>(recipes: R[], url: string): R | undefined {
	const wanted = plain(url);
	return wanted === null ? undefined : recipes.find((r) => r.sourceUrl !== null && plain(r.sourceUrl) === wanted);
}
