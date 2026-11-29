import type { CalendarWriter, EventStore } from './types.ts';
import { currentDetails, deleteOccurrence, editEvent, editSeries, newEvent, seriesDetails } from './icalEdit.ts';
import { addRule, endSeries, eventLike, readRule, setUntil } from './icalRule.ts';

// iCloud's write side for the outbox: each edit reads the event's whole resource, changes its text,
// and writes it back only if it's unchanged since (its etag). The calendar isn't needed: a remoteId is
// the resource's own URL (plus "#<recurrence id>" for one day of a repeat), and a series' id is that URL.

type Version = { etag: string; data: string };
const hrefOf = (remoteId: string) => remoteId.split('#')[0];

export function icalStore(w: CalendarWriter): EventStore {
	return {
		async create(_calendar, remoteId, details) {
			const href = hrefOf(remoteId);
			const uid = href
				.split('/')
				.pop()!
				.replace(/\.ics$/, '');
			// False means it's there already (sent before, but the reply was lost): done either way.
			await w.writeEvent(href, '', newEvent(uid, details));
		},
		async read(_calendar, remoteId) {
			const href = hrefOf(remoteId);
			const res = await w.getEvent(href);
			return res && { details: currentDetails(res.data, href, remoteId), version: res };
		},
		update(_calendar, remoteId, version, changes) {
			const v = version as Version;
			const href = hrefOf(remoteId);
			return w.writeEvent(href, v.etag, editEvent(v.data, href, remoteId, changes));
		},
		remove(_calendar, remoteId, version) {
			const v = version as Version;
			const href = hrefOf(remoteId);
			return w.writeEvent(href, v.etag, deleteOccurrence(v.data, href, remoteId));
		},
		async readSeries(_calendar, seriesId) {
			const res = await w.getEvent(seriesId);
			return res && { details: seriesDetails(res.data), version: res };
		},
		updateSeries(_calendar, seriesId, version, changes) {
			const v = version as Version;
			return w.writeEvent(seriesId, v.etag, editSeries(v.data, changes));
		},
		removeSeries(_calendar, seriesId, version) {
			return w.writeEvent(seriesId, (version as Version).etag, null);
		},
		async readRule(_calendar, seriesId) {
			const res = await w.getEvent(seriesId);
			return res && { ...readRule(res.data), version: res };
		},
		addRule(_calendar, seriesId, version, d) {
			const v = version as Version;
			return w.writeEvent(seriesId, v.etag, addRule(v.data, d));
		},
		setUntil(_calendar, seriesId, version, repeat) {
			const v = version as Version;
			return w.writeEvent(seriesId, v.etag, setUntil(v.data, repeat));
		},
		async endSeries(_calendar, remoteId, version, keep) {
			const v = version as Version;
			const href = hrefOf(remoteId);
			const left = endSeries(v.data, remoteId.slice(href.length + 1), keep);
			return (await w.writeEvent(href, v.etag, left)) && (left === null ? 'all' : 'part');
		},
		async createLike(_calendar, href, version, d) {
			const uid = href
				.split('/')
				.pop()!
				.replace(/\.ics$/, '');
			if (!(await w.writeEvent(href, '', eventLike((version as Version).data, uid, d))))
				throw new Error('It is there already');
		},
	};
}
