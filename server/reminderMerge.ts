import { randomUUID } from 'node:crypto';
import type { DB } from './db.ts';
import { forgetAlerts, setItem, tidy, type ItemRow } from './lists.ts';
import type { PhoneReminder, ReminderEdit, ReminderEditResults } from '../shared/reminderLinks.ts';

// Keeping a Sprig list and a Reminders list the same (reminderLinks.ts). Each item on both is a pair, which
// remembers how the two last agreed, so a difference says which side changed. Both changed the same thing:
// the later change is kept. A pair outlives its Sprig item (a trigger notes that it went, and whether it
// was ticked), so a deletion here can be told from a reminder that's new there.

export interface LinkRow {
	list_id: string;
	phone: string;
	phone_name: string;
	member_id: string;
	calendar_id: string;
	calendar_name: string;
	wake_token: string | null;
	wake_sandbox: number;
	last_sync: string | null;
	lost: 'access' | 'list' | null;
	emptied_at: string | null;
}
interface PairRow {
	id: string;
	list_id: string;
	item_id: string;
	/** null: the phone hasn't made it yet. */
	reminder_id: string | null;
	/** As the two last agreed (for one not made yet, as it was handed out). */
	title: string;
	done: number;
	due: string | null;
	alarm: number;
	/** The edit handed to the phone and not heard back about: JSON of its changes. */
	sent: string | null;
	fails: number;
	/** The Sprig item was deleted: while it was open, or ticked. */
	gone: 'open' | 'done' | null;
}
interface Values {
	title: string;
	done: boolean;
	due: string | null;
}

/** When this many reminders, all there were, go at once, it may be iCloud signing in or out: they wait. */
const ALL_GONE = 3;
const ALL_GONE_MS = 10 * 60_000;
/** After this many failures a change no longer wakes the phone (it's still tried whenever the phone sends). */
const FAILS = 3;

const lower = (s: string) => s.toLowerCase();
const cleanTitle = (s: string) => tidy(s).slice(0, 300);
/** Due to the minute, the same instant always written the same way; what isn't a when is none. */
export const cleanDue = (due: string | null) => {
	if (!due || /^\d{4}-\d{2}-\d{2}$/.test(due)) return due || null;
	const t = Date.parse(due);
	return Number.isNaN(t) ? null : new Date(Math.floor(t / 60_000) * 60_000).toISOString();
};
const ofItem = (i: ItemRow): Values => ({ title: cleanTitle(i.title), done: i.done === 1, due: cleanDue(i.due) });
const ofPair = (p: PairRow): Values => ({ title: p.title, done: p.done === 1, due: p.due });

/** What's different in `to`. */
function changesBetween(from: Values, to: Values): Partial<Values> {
	return {
		...(from.title !== to.title && { title: to.title }),
		...(from.done !== to.done && { done: to.done }),
		...(from.due !== to.due && { due: to.due }),
	};
}

const itemsOf = (db: DB, listId: string) =>
	db.prepare('SELECT rowid, * FROM list_items WHERE list_id = ? ORDER BY created_at, rowid').all(listId) as ItemRow[];
const pairsOf = (db: DB, listId: string) =>
	db.prepare('SELECT * FROM reminder_pairs WHERE list_id = ? ORDER BY rowid').all(listId) as PairRow[];
const dropPair = (db: DB, id: string) => db.prepare('DELETE FROM reminder_pairs WHERE id = ?').run(id);

function savePair(db: DB, p: PairRow) {
	db.prepare(
		`INSERT INTO reminder_pairs (id, list_id, item_id, reminder_id, title, done, due, alarm, sent, fails, gone)
     VALUES (@id, @list_id, @item_id, @reminder_id, @title, @done, @due, @alarm, @sent, @fails, @gone)
     ON CONFLICT (id) DO UPDATE SET item_id = @item_id, reminder_id = @reminder_id, title = @title, done = @done,
       due = @due, alarm = @alarm, sent = @sent, fails = @fails, gone = @gone`,
	).run(p);
}

const newPair = (listId: string, itemId: string, reminderId: string | null, v: Values, alarm: boolean): PairRow => ({
	id: randomUUID(),
	list_id: listId,
	item_id: itemId,
	reminder_id: reminderId,
	title: v.title,
	done: v.done ? 1 : 0,
	due: v.due,
	alarm: alarm ? 1 : 0,
	sent: null,
	fails: 0,
	gone: null,
});

function addItem(db: DB, listId: string, v: Values) {
	const id = randomUUID();
	db.prepare('INSERT INTO list_items (id, list_id, title, due) VALUES (?, ?, ?, ?)').run(id, listId, v.title, v.due);
	return id;
}

/**
 * Brings a list and what the phone has in step: Sprig's side is changed here, and what the phone is to
 * change is returned. Run in a transaction.
 */
export function mergeList(db: DB, link: LinkRow, sent: PhoneReminder[], now = new Date()): ReminderEdit[] {
	const listId = link.list_id;
	// What it has, by its id. One with no name yet is left alone, but counts as there.
	const phone = new Map(
		sent.map((r) => [
			r.id,
			{ ...r, title: cleanTitle(r.title), due: cleanDue(r.due), changed: Date.parse(r.changedAt ?? '') || 0 },
		]),
	);
	const edits: ReminderEdit[] = [];
	const edit = (p: PairRow, op: ReminderEdit['op'], changes: ReminderEdit['changes']) => {
		p.sent = JSON.stringify(changes);
		savePair(db, p);
		edits.push({
			id: p.id,
			op,
			calendarId: link.calendar_id,
			reminderId: p.reminder_id,
			changes,
			version: `${op} ${p.sent}`,
		});
	};

	// Reminders paired with nothing yet.
	const paired = new Set(pairsOf(db, listId).map((p) => p.reminder_id));
	const loose = new Set([...phone.keys()].filter((id) => !paired.has(id) && phone.get(id)!.title));
	const findLoose = (title: string, openOnly: boolean) =>
		[...loose].find((id) => lower(phone.get(id)!.title) === lower(title) && !(openOnly && phone.get(id)!.done));

	// An add whose result never arrived, or a reminder whose id changed (iCloud started afresh): the same
	// name is the same one.
	for (const p of pairsOf(db, listId)) {
		if (p.reminder_id && phone.has(p.reminder_id)) continue;
		// Not for one deleted here or ticked: a new reminder of that name is a new one.
		if (p.reminder_id && (p.gone || p.done)) continue;
		const id = findLoose(p.title, p.reminder_id !== null);
		if (!id) continue;
		loose.delete(id);
		savePair(db, { ...p, reminder_id: id, sent: null });
	}

	const items = new Map(itemsOf(db, listId).map((i) => [i.id, i]));
	const pairs = pairsOf(db, listId);

	// Every open one gone at once: wait, in case they come back.
	const known = pairs.filter((p) => p.reminder_id && !p.done);
	const allGone = known.length >= ALL_GONE && known.every((p) => !phone.has(p.reminder_id!));
	const emptiedAt = allGone ? (link.emptied_at ?? now.toISOString()) : null;
	const hold = emptiedAt !== null && now.getTime() - Date.parse(emptiedAt) < ALL_GONE_MS;
	db.prepare('UPDATE reminder_links SET emptied_at = ? WHERE list_id = ?').run(emptiedAt, listId);

	for (const p of pairs) {
		const item = items.get(p.item_id);
		const there = p.reminder_id ? phone.get(p.reminder_id) : undefined;

		if (!p.reminder_id) {
			// Not made there yet: handed out (again), as it is now. Ticked or deleted meanwhile, there's no need.
			if (!item || item.done) dropPair(db, p.id);
			else {
				const v = ofItem(item);
				edit({ ...p, title: v.title, due: v.due }, 'add', { ...v });
			}
			continue;
		}

		if (!there) {
			if (!item || p.done || item.done) {
				// Gone from both, or ticked: one ticked long ago isn't sent any more, and isn't deleted for that.
				if (!hold) dropPair(db, p.id);
			} else if (!hold) {
				const base = ofPair(p);
				const mine = ofItem(item);
				dropPair(db, p.id);
				// Changed here since: kept, and made there again (below). Otherwise deleted there, so here.
				if (mine.title === base.title && mine.due === base.due) {
					db.prepare('DELETE FROM list_items WHERE id = ?').run(item.id);
					forgetAlerts(db, item.id);
					items.delete(item.id);
				}
			}
			continue;
		}

		const base = ofPair(p);
		// Handed out and saved there, though the result never arrived: that's how they agree.
		const out = p.sent ? (JSON.parse(p.sent) as Partial<Values>) : {};
		const agreed: Values = {
			title: out.title !== undefined && there.title === out.title ? out.title : base.title,
			done: out.done !== undefined && there.done === out.done ? out.done : base.done,
			due: out.due !== undefined && there.due === out.due ? out.due : base.due,
		};
		const theirs: Values = { title: there.title || agreed.title, done: there.done, due: there.due };
		const theyChanged = changesBetween(agreed, theirs);

		if (!item) {
			if (there.done) dropPair(db, p.id);
			// Ticked and cleared here: ticked there, kept with Reminders' own completed ones.
			else if (p.gone === 'done') edit(p, 'update', { done: true });
			else if (theyChanged.title !== undefined || theyChanged.due !== undefined) {
				// Deleted here, but changed there since: back here.
				const id = addItem(db, listId, theirs);
				savePair(db, { ...newPair(listId, id, there.id, theirs, there.alarm), id: p.id });
			} else edit(p, 'delete', {});
			continue;
		}

		const mine = ofItem(item);
		const iChanged = changesBetween(agreed, mine);
		const theyAreLater = there.changed > Date.parse(item.updated_at ?? item.created_at);
		const take = { ...theyChanged };
		for (const k of ['title', 'done', 'due'] as const) {
			if (k in take && k in iChanged && !theyAreLater) delete take[k];
		}
		if (Object.keys(take).length) setItem(db, item, take, link.member_id);
		const result = { ...mine, ...take };
		// They agree on what the phone has, but for what it's about to change.
		const next: PairRow = {
			...p,
			title: theirs.title,
			done: theirs.done ? 1 : 0,
			due: theirs.due,
			alarm: there.alarm ? 1 : 0,
			sent: null,
		};
		const give = changesBetween(theirs, result);
		if (Object.keys(give).length) edit(next, 'update', give);
		else savePair(db, { ...next, fails: 0 });
	}

	// New there: one of the same name here that's open is it; otherwise it's new here. Ticked ones that
	// were never here stay there.
	const pairedItems = new Set(pairsOf(db, listId).map((p) => p.item_id));
	const free = itemsOf(db, listId).filter((i) => !pairedItems.has(i.id) && !i.done);
	for (const id of loose) {
		const r = phone.get(id)!;
		if (r.done) continue;
		const at = free.findIndex((i) => lower(cleanTitle(i.title)) === lower(r.title));
		const item = at >= 0 ? free.splice(at, 1)[0] : undefined;
		const base: Values = { title: r.title, done: false, due: r.due };
		const p = newPair(listId, item?.id ?? addItem(db, listId, base), id, base, r.alarm);
		// Joined: the name and any when here are kept, otherwise their when is taken.
		if (item && !item.due && r.due) setItem(db, item, { due: r.due }, link.member_id);
		const give = item
			? changesBetween(base, { ...base, title: cleanTitle(item.title), due: cleanDue(item.due) ?? r.due })
			: {};
		if (Object.keys(give).length) edit(p, 'update', give);
		else savePair(db, p);
	}
	// New here.
	for (const i of free) {
		const v = ofItem(i);
		edit(newPair(listId, i.id, null, v, false), 'add', { ...v });
	}
	return edits;
}

/** What the phone did with the edits it was handed. */
export function takeResults(db: DB, phone: string, results: ReminderEditResults['results']) {
	const find = db.prepare(
		`SELECT p.* FROM reminder_pairs p JOIN reminder_links l ON l.list_id = p.list_id WHERE p.id = ? AND l.phone = ?`,
	);
	let saved = 0;
	for (const r of results) {
		const p = find.get(r.id, phone) as PairRow | undefined;
		// Handed out again since, with something else: the next send sorts it out.
		const op = r.version.split(' ', 1)[0];
		if (!p?.sent || r.version !== `${op} ${p.sent}`) continue;
		if (!r.ok || (op === 'add' && !r.reminderId)) {
			db.prepare('UPDATE reminder_pairs SET fails = fails + 1 WHERE id = ?').run(p.id);
			continue;
		}
		saved++;
		if (op === 'delete') {
			dropPair(db, p.id);
			continue;
		}
		const did = JSON.parse(p.sent) as Partial<Values>;
		savePair(db, {
			...p,
			reminder_id: p.reminder_id ?? r.reminderId,
			title: did.title ?? p.title,
			done: did.done === undefined ? p.done : did.done ? 1 : 0,
			due: did.due === undefined ? p.due : did.due,
			alarm: did.due === undefined ? p.alarm : 0,
			sent: null,
			fails: 0,
		});
	}
	return saved;
}

/** Whether anything on this list waits for the phone. */
export function waiting(db: DB, listId: string) {
	const items = new Map(itemsOf(db, listId).map((i) => [i.id, i]));
	for (const p of pairsOf(db, listId)) {
		const item = items.get(p.item_id);
		items.delete(p.item_id);
		if (p.fails >= FAILS) continue;
		if (!item) {
			// Deleted before the phone made it, or ticked on both: nothing to do there.
			if (p.reminder_id ? !p.done : p.sent) return true;
		} else if (!p.reminder_id || Object.keys(changesBetween(ofPair(p), ofItem(item))).length) return true;
	}
	return [...items.values()].some((i) => !i.done);
}
