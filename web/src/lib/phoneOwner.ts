import { api } from './api';
import { isApp, phoneCalendarsShared, stopPhoneCalendars } from './native';

// The phone keeps what it shares for the whole device (ios/App/App/PhoneCalendars.swift), and sends it with
// whoever is signed in. So it also notes here whose calendars they are (household and person): switched to
// another household, or someone else signed in, it stops, instead of sending one family's calendars to another.
const KEY = 'sprig.phoneCalendars.for';
const ownerOf = (s: { household: { id: string } | null; memberId: string | null }) =>
	s.household && s.memberId ? `${s.household.id}:${s.memberId}` : null;

/** Notes that this phone's calendars are now shared for the person signed in. */
export function notePhoneOwner(s: { household: { id: string } | null; memberId: string | null }) {
	const owner = ownerOf(s);
	if (owner) localStorage.setItem(KEY, owner);
}

/**
 * What this phone shares, if it's for the person signed in here; signed in as someone else (or another
 * household), it stops sharing and gives null.
 * Shared before the note was kept: it's theirs when this household lists the phone as theirs.
 */
export async function phoneShareHere() {
	if (!isApp) return null;
	const shared = await phoneCalendarsShared();
	if (!shared) return null;
	const status = await api.authStatus();
	// Not signed in (or the sign-in couldn't be read, Sprig started in the background with the phone
	// locked): nothing to send, but nothing to stop either. Signing out stops it (forgetSession).
	if (!status.signedIn) return null;
	const owner = ownerOf(status);
	let noted = localStorage.getItem(KEY);
	if (!noted && owner) {
		const phones = await api.phones();
		if (phones.some((p) => p.id === shared.phone && p.memberId === status.memberId)) {
			localStorage.setItem(KEY, owner);
			noted = owner;
		}
	}
	if (owner && noted === owner) return shared;
	await stopPhoneCalendars();
	localStorage.removeItem(KEY);
	return null;
}
