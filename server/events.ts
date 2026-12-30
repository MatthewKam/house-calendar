import { canRepeat, type SyncedEdits } from './calendars.ts';
import type { FastifyInstance } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { LIVE_TIMES, liveAnswer, type LiveTimes } from './shopping.ts';
import type { DB } from './db.ts';
import { isDay, allMembersExist, schemaOf } from './schemas.ts';
import { applyPeople, assignManually } from './people.ts';
import { cancelDelete, diff, outboxStatus, queueCreate, queueEdit, queueSeries, resolveConflict } from './outbox.ts';
import type { Viewer } from './auth.ts';
import { packEvents } from './packLists.ts';
import {
	addChecklist,
	CHECKLIST_SQL,
	dropChecklist,
	holdTicks,
	registerChecklists,
	toChecklist,
} from './checklists.ts';
import {
	accessFor,
	eventAccess,
	kidIds,
	setVisibility,
	VISIBILITY_SQL,
	type Access,
	type Visibility,
} from './privacy.ts';
import {
	EventInput,
	EventPatch,
	EventPeople,
	EventRange,
	ToPackQuery,
	type PackedAway,
	type ToPackEvent,
	EventSpecial,
	EventVisibility,
	Resolve,
	type CalEvent,
	type EventRule,
	type OutboxStatus,
} from '../shared/events.ts';
import {
	addWallRepeat,
	changeWallRepeat,
	changeWallRule,
	forgetWallRepeat,
	isWallRepeat,
	makeWallRepeat,
	registerWallRepeats,
	removeWallRepeat,
	restoreWallRepeat,
	setWallRepeatPeople,
} from './wallRepeats.ts';
import { knownZone, realZone, repeatProblem } from './providers/repeat.ts';
import { changeEventRule, readEventRule, RuleError } from './rules.ts';
import { PHONE_WAITING, queuePhoneRule, readPhoneRule, ruleWaiting } from './phoneRules.ts';
import { setEventAlert } from './eventAlerts.ts';
import { addReminder, forProblem, newEventSees, packLater, reminderProblem, toPack } from './specialReminders.ts';
import type { Repeat } from '../shared/repeat.ts';
import type { z } from 'zod';

// Events on the wall: its own, and synced ones (iCloud), whose edits go through the outbox
// (outbox.ts) and are sent to iCloud shortly after.

interface EventRow {
	id: string;
	calendar_id: string;
	title: string;
	remote_id: string | null;
	series_id: string | null;
	time_zone: string | null;
	all_day: number;
	start: string;
	end: string;
	sync_state: string;
	location: string | null;
	notes: string | null;
	photo_id: string | null;
	etag: string | null;
	/** JSON array of member ids, in family order; [] means everyone. */
	member_ids: string;
	/** Who sees it (privacy.ts): its own setting, else its calendar's. */
	visibility: Visibility;
	/** Marked special: a countdown on kid mode's Today. */
	special: number;
	/** Its flyer: photo_id, or a synced event's from event_flyers. */
	flyer_id: string | null;
	/** What to bring (checklists.ts): a JSON array. */
	checklist: string;
	/** How it repeats, kept on this wall only: JSON. */
	rule: string | null;
	/** A phone's that it says doesn't repeat. */
	once: number | null;
}

/** Keeps a synced event's flyer (every repeat of it), or lets it go (null). */
function setFlyer(db: DB, eventId: string, photoId: string | null) {
	const ev = seriesOf(db, eventId);
	if (!ev) return;
	if (photoId) {
		db.prepare(
			`INSERT INTO event_flyers (calendar_id, series_key, photo_id) VALUES (?, ?, ?)
      ON CONFLICT (calendar_id, series_key) DO UPDATE SET photo_id = excluded.photo_id`,
		).run(ev.calendar_id, ev.key, photoId);
	} else db.prepare('DELETE FROM event_flyers WHERE calendar_id = ? AND series_key = ?').run(ev.calendar_id, ev.key);
}

// Event columns plus who it's for, from event_members, who sees it, whether it's special, and its
// flyer (a synced event's is kept in event_flyers), and what to bring.
const SERIES_OF = 's.calendar_id = e.calendar_id AND s.series_key = COALESCE(e.series_id, e.id)';
const EVENT_SELECT = `
  SELECT e.*, COALESCE(e.photo_id, (SELECT s.photo_id FROM event_flyers s WHERE ${SERIES_OF})) AS flyer_id,
    (SELECT json_group_array(member_id) FROM (
    SELECT em.member_id FROM event_members em JOIN members m ON m.id = em.member_id
    WHERE em.event_id = e.id ORDER BY m.sort_order, m.created_at)) AS member_ids,
    ${VISIBILITY_SQL} AS visibility,
    EXISTS (SELECT 1 FROM event_special s WHERE ${SERIES_OF}) AS special,
    ${CHECKLIST_SQL} AS checklist,
    CASE WHEN e.calendar_id = 'local' THEN (SELECT json_extract(r.details, '$.repeat') FROM event_repeats r
      WHERE r.id = e.series_id) END AS rule,
    (SELECT p.rules IS NOT NULL AND COALESCE(json_extract(p.rules, '$."' || e.series_id || '".repeats'), 0) = 0
       AND e.remote_id NOT LIKE 'sprig-new:%' AND e.sync_state != 'pending_create'
       AND NOT EXISTS (SELECT 1 FROM event_outbox o WHERE o.calendar_id = e.calendar_id AND o.remote_id = e.remote_id
         AND json_extract(o.changes, '$.repeat') IS NOT NULL)
     FROM calendars c JOIN phones p ON c.source = 'phone:' || p.id WHERE c.id = e.calendar_id) AS once
  FROM events e`;

/** Each household's last events fingerprint, and how many writes its database had made when it was taken. */
const stamps = new WeakMap<DB, { writes: number; stamp: string }>();

/**
 * A fingerprint of everything the calendar shows (every event as the range sends it, and the calendars'
 * names, colours and whether they're hidden): it changes when any of it does, except when it was last saved. Worked out again only after
 * something was written to the household's database, so asking every second costs next to nothing; a sync
 * that rewrites the same events leaves it as it was.
 */
export function eventsStamp(db: DB): string {
	const writes = (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
	const known = stamps.get(db);
	if (known?.writes === writes) return known.stamp;
	const hash = createHash('sha1');
	// Not updated_at: a sync sets it afresh even when nothing changed, and it isn't shown.
	for (const row of db.prepare(`${EVENT_SELECT} ORDER BY e.id`).iterate() as Iterable<Record<string, unknown>>) {
		const { updated_at: _, ...shown } = row;
		hash.update(JSON.stringify(shown));
	}
	hash.update(JSON.stringify(db.prepare('SELECT id, name, color, hidden FROM calendars ORDER BY id').raw().all()));
	const stamp = hash.digest('hex').slice(0, 16);
	stamps.set(db, { writes, stamp });
	return stamp;
}

/** An event's calendar and series (every repeat of it), which its special mark and flyer are kept by. */
const seriesOf = (db: DB, eventId: string) =>
	db.prepare('SELECT calendar_id, COALESCE(series_id, id) AS key FROM events WHERE id = ?').get(eventId) as
		{ calendar_id: string; key: string } | undefined;

/** Marks an event (every repeat of it) special, or not. */
function setSpecial(db: DB, eventId: string, special: boolean) {
	const ev = seriesOf(db, eventId);
	if (!ev) return false;
	if (special)
		db.prepare('INSERT OR IGNORE INTO event_special (calendar_id, series_key) VALUES (?, ?)').run(
			ev.calendar_id,
			ev.key,
		);
	else db.prepare('DELETE FROM event_special WHERE calendar_id = ? AND series_key = ?').run(ev.calendar_id, ev.key);
	return true;
}

const toEvent = (r: EventRow): CalEvent => ({
	id: r.id,
	calendarId: r.calendar_id,
	memberIds: JSON.parse(r.member_ids) as string[],
	title: r.title,
	allDay: r.all_day === 1,
	start: r.start,
	end: r.end,
	syncState: r.sync_state,
	timeZone: r.time_zone,
	location: r.location,
	// One day of a repeating event. (Each of a phone's has a '#'; newer ones say which repeat.)
	repeats: !!r.remote_id?.includes('#') && r.once !== 1,
	repeat: r.rule ? (JSON.parse(r.rule) as Repeat) : null,
	visibility: r.visibility,
	special: !!r.special,
	// Its notes (an iCloud event's are its own, synced both ways), and the flyer it was read from.
	notes: r.notes,
	photoUrl: r.flyer_id && `/api/photos/${r.flyer_id}/full`,
	// What to bring, ticked for this time it happens.
	checklist: toChecklist(r.checklist),
	planKey: `series:${r.calendar_id}:${r.series_id ?? r.id}`,
});
/** A Busy event someone else is on: just the time and who, never its title or place. */
const asBusy = (r: EventRow): CalEvent => ({
	...toEvent(r),
	title: 'Busy',
	timeZone: null,
	location: null,
	notes: null,
	photoUrl: null,
	checklist: [],
	busy: true,
});

/** A title as copies are matched by: ignoring case and spacing. */
const titleKey = (t: string) => t.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The same event often sits in two calendars (a shared family calendar and a personal one), so
 * show it once: same title (ignoring case and spacing) and same start and end. Of the copies, keep
 * one that says who it's for, then one added on the wall (those can be edited here).
 */
function dedupe(rows: EventRow[], access?: Map<EventRow, Access>): EventRow[] {
	// A copy the viewer sees in full beats one they only see as Busy.
	const rank = (r: EventRow) =>
		(access?.get(r) === 'busy' ? 4 : 0) + (r.member_ids !== '[]' ? 0 : 2) + (r.calendar_id === 'local' ? 0 : 1);
	const best = new Map<string, EventRow>();
	for (const r of rows) {
		const key = [titleKey(r.title), r.all_day, r.start, r.end].join('\n');
		const kept = best.get(key);
		if (!kept || rank(r) < rank(kept)) best.set(key, r);
	}
	// Keep the query's order.
	const keep = new Set(best.values());
	return rows.filter((r) => keep.has(r));
}

/** An event's own fields, as a new one has them once filled in, or an edit merged with what it had. */
type EventFields = Omit<
	EventInput,
	'calendarId' | 'visibility' | 'special' | 'checklist' | 'reminders' | 'alert' | 'repeat' | 'timeZone'
>;

function validateTimes(ev: Pick<EventFields, 'allDay' | 'start' | 'end'>): string | null {
	if (ev.allDay) {
		if (!isDay(ev.start) || !isDay(ev.end)) return 'All-day events use YYYY-MM-DD dates';
		return ev.end > ev.start ? null : 'End must be after start';
	}
	const start = Date.parse(ev.start);
	const end = Date.parse(ev.end);
	if (Number.isNaN(start) || Number.isNaN(end)) return 'Timed events need ISO date-times';
	return end > start ? null : 'End must be after start';
}

// Synced events can be changed here only when the calendar service takes edits (iCloud and Google do).
const READ_ONLY = 'This event comes from iCloud. Change it on your iPhone or Mac.';
const GOOGLE_READ_ONLY = 'This event comes from Google Calendar. Change it there.';
const APP_READ_ONLY = "This event comes from another app's calendar. Change it in that app.";
const PHONE_READ_ONLY =
	"This event comes from a phone that can't take changes from Sprig yet. Change it on that phone.";

/**
 * Event routes. `syncedEdits` is present when changes to synced events can be sent to iCloud (soon()
 * sends a new edit after the Undo window); without it, synced events are read-only.
 */
export function registerEvents(app: FastifyInstance, db: DB, syncedEdits?: SyncedEdits, live: LiveTimes = LIVE_TIMES) {
	registerWallRepeats(app, db);
	// ---- Events ------------------------------------------------------------

	// An open screen asks again and again; each ask is answered as soon as anything it shows changes
	// (a Google calendar the moment Google says, another device's edit), or after a wait as it is. The
	// answer is only the fingerprint: the screen then fetches the events it's showing.
	app.get<{ Querystring: { stamp?: string } }>('/api/events/live', async (req, reply) => {
		const { stamp } = await liveAnswer(
			() => eventsStamp(db),
			req.query.stamp,
			reply,
			live,
			() => db.open,
		);
		return { stamp };
	});
	const getEvent = (id: string) => toEvent(db.prepare(`${EVENT_SELECT} WHERE e.id = ?`).get(id) as EventRow);
	const knownPhoto = (id?: string | null) => !id || !!db.prepare('SELECT 1 FROM photos WHERE id = ?').get(id);
	/** Replaces who a wall event is for. */
	function setMembers(eventId: string, memberIds: string[]) {
		db.prepare('DELETE FROM event_members WHERE event_id = ?').run(eventId);
		const add = db.prepare('INSERT OR IGNORE INTO event_members (event_id, member_id) VALUES (?, ?)');
		for (const m of memberIds) add.run(eventId, m);
	}

	// Returns events overlapping [from, to). from/to are YYYY-MM-DD in the display's local zone,
	// passed with their UTC instants so timed and all-day events can both be compared.
	app.get<{ Querystring: z.infer<typeof EventRange> }>(
		'/api/events',
		{ schema: { querystring: schemaOf(EventRange) } },
		async (req) => {
			const { from, to, fromDay, toDay } = req.query;
			// Saved pack lists join the events that call for one.
			packEvents(db);
			const rows = db
				.prepare(
					`${EVENT_SELECT}
      WHERE e.sync_state != 'pending_delete'
        AND e.calendar_id NOT IN (SELECT id FROM calendars WHERE hidden = 1)
        AND ((e.all_day = 0 AND e.start < @to AND e.end > @from)
          OR (e.all_day = 1 AND e.start < @toDay AND e.end > @fromDay))
      ORDER BY e.all_day DESC, e.start`,
				)
				.all({ from, to, fromDay, toDay }) as EventRow[];
			// Only what this viewer may see: Busy ones as just their time, and none they can't.
			const kids = kidIds(db);
			const access = new Map(
				rows.map((r) => [r, accessFor(req.raw.viewer, kids, r.visibility, JSON.parse(r.member_ids))]),
			);
			return dedupe(
				rows.filter((r) => access.get(r) !== 'none'),
				access,
			).map((r) => (access.get(r) === 'busy' ? asBusy(r) : toEvent(r)));
		},
	);

	// What the person asking is to pack for now (their reminders with the pack list), soonest first.
	app.get<{ Querystring: z.infer<typeof ToPackQuery> }>(
		'/api/events/to-pack',
		{ schema: { querystring: schemaOf(ToPackQuery) } },
		async (req, reply): Promise<ToPackEvent[] | undefined> => {
			const { timeZone } = req.query;
			if (!realZone(timeZone)) return reply.code(400).send({ error: 'Unknown time zone' });
			const viewer = req.raw.viewer;
			if (viewer && (viewer.role !== 'guardian' || !viewer.memberId)) return [];
			packEvents(db);
			return toPack(db, viewer?.memberId ?? null, timeZone, new Date()).map(({ id, later, due }) => ({
				...getEvent(id),
				later,
				due,
			}));
		},
	);

	// Put away on your Today until later, or (Undo) back. The privacy guard has checked they can see it.
	app.post<{ Params: { id: string }; Body: z.infer<typeof ToPackQuery> }>(
		'/api/events/:id/later',
		{ schema: { body: schemaOf(ToPackQuery) } },
		async (req, reply): Promise<PackedAway | undefined> => {
			if (!realZone(req.body.timeZone)) return reply.code(400).send({ error: 'Unknown time zone' });
			const viewer = req.raw.viewer;
			if (viewer && (viewer.role !== 'guardian' || !viewer.memberId))
				return reply.code(403).send({ error: 'Reminders are for grown-ups' });
			const until = packLater(db, viewer?.memberId ?? null, req.params.id, req.body.timeZone, new Date());
			return until ? { until } : reply.code(409).send({ error: "There's no later before it starts" });
		},
	);
	app.delete<{ Params: { id: string } }>('/api/events/:id/later', async (req, reply) => {
		db.prepare('DELETE FROM pack_later WHERE member_id = ? AND event_id = ?').run(
			req.raw.viewer?.memberId ?? '',
			req.params.id,
		);
		return reply.code(204).send();
	});

	// calendarId: an iCloud or Google calendar to add it to (sent there shortly); left out, it stays on the wall.
	// visibility: who sees it, when not its calendar's default. special: a countdown on kid mode's Today.
	app.post<{ Body: EventInput }>('/api/events', { schema: { body: schemaOf(EventInput) } }, async (req, reply) => {
		const ev = req.body;
		const err = validateTimes(ev);
		if (err) return reply.code(400).send({ error: err });
		if (!allMembersExist(db, ev.memberIds)) return reply.code(400).send({ error: 'Unknown member' });
		if (!knownPhoto(ev.photoId)) return reply.code(400).send({ error: 'Unknown photo' });
		if (ev.timeZone && !realZone(ev.timeZone)) return reply.code(400).send({ error: 'Unknown time zone' });
		const timeZone = ev.allDay ? null : knownZone(ev.timeZone);
		if (ev.repeat) {
			if (!canRepeat(db, ev.calendarId ?? 'local'))
				return reply.code(400).send({ error: "Events in that calendar can't repeat from here yet" });
			const problem = repeatProblem(ev.repeat, ev);
			if (problem) return reply.code(400).send({ error: problem });
		}
		// Its maker's own reminders, saved with it (a phone gives a new event another id once it has it, and
		// what's kept about it moves along: phoneOutbox.ts).
		const reminders = ev.reminders ?? [];
		const viewer = req.raw.viewer;
		const remindOf = (ev.checklist ?? []).flatMap((x) => x.remind ?? []);
		const alerts = ev.alerts ?? (ev.alert === undefined ? [] : [ev.alert]);
		if ((reminders.length || remindOf.length || alerts.length) && viewer && viewer.role !== 'guardian')
			return reply.code(403).send({ error: 'Reminders and alerts are for grown-ups' });
		for (const r of [...reminders, ...remindOf]) {
			const problem = reminderProblem(r, !ev.allDay) ?? forProblem(viewer, r.forId, newEventSees(db, ev));
			if (problem) return reply.code(400).send({ error: problem });
		}
		// Its list too, kept the same way.
		const remind = (id: string) => {
			const added = addChecklist(db, id, ev.checklist ?? []);
			const key = getEvent(id)?.planKey;
			if (key)
				for (const { id: itemId, item } of added)
					for (const r of item.remind ?? [])
						addReminder(db, viewer?.memberId ?? null, key, ev.title.trim(), { ...r, itemId, pack: true });
			if (key) for (const r of reminders) addReminder(db, viewer?.memberId ?? null, key, ev.title.trim(), r);
			for (const minutes of alerts) setEventAlert(db, viewer?.memberId ?? null, id, { was: null, minutes });
		};
		if (req.body.calendarId && req.body.calendarId !== 'local') {
			const cal = db
				.prepare(`SELECT id, remote_id, writable FROM calendars WHERE id = ? AND provider != 'local'`)
				.get(req.body.calendarId) as { id: string; remote_id: string; writable: number } | undefined;
			if (!cal) return reply.code(400).send({ error: 'Unknown calendar' });
			if (!syncedEdits || !cal.writable)
				return reply.code(409).send({ error: "That calendar can't be added to from here" });
			const id = queueCreate(db, cal, {
				title: ev.title.trim(),
				allDay: ev.allDay,
				start: ev.start,
				end: ev.end,
				location: ev.location?.trim() || null,
				notes: ev.notes?.trim() || null,
				...(timeZone ? { timeZone } : {}),
				...(ev.repeat ? { repeat: ev.repeat } : {}),
			});
			// Who it's for, who sees it, special and the flyer are kept on this display, like any iCloud event's.
			if (ev.memberIds.length) assignManually(db, id, ev.memberIds);
			if (req.body.visibility) setVisibility(db, id, req.body.visibility);
			if (req.body.special) setSpecial(db, id, true);
			if (ev.photoId) setFlyer(db, id, ev.photoId);
			remind(id);
			// Sent straight away: there's nothing in the calendar to lose, and Undo deletes it straight away too.
			(syncedEdits.now ?? syncedEdits.soon)();
			reply.code(201);
			return getEvent(id);
		}
		let id: string = randomUUID();
		const { repeat } = ev;
		db.transaction(() => {
			if (repeat) {
				id = addWallRepeat(
					db,
					{
						title: ev.title.trim(),
						allDay: ev.allDay,
						start: ev.start,
						end: ev.end,
						location: ev.location?.trim() || null,
						notes: ev.notes?.trim() || null,
						repeat,
					},
					ev.memberIds,
				);
				// Kept for all its days, as a synced event's is.
				if (ev.photoId) setFlyer(db, id, ev.photoId);
				if (req.body.visibility) setVisibility(db, id, req.body.visibility);
				if (req.body.special) setSpecial(db, id, true);
				remind(id);
				return;
			}
			db.prepare(
				`INSERT INTO events (id, calendar_id, title, all_day, start, end, location, notes, photo_id, time_zone) VALUES (?, 'local', ?, ?, ?, ?, ?, ?, ?, ?)`,
			).run(
				id,
				ev.title.trim(),
				ev.allDay ? 1 : 0,
				ev.start,
				ev.end,
				ev.location?.trim() || null,
				ev.notes?.trim() || null,
				ev.photoId ?? null,
				timeZone,
			);
			setMembers(id, ev.memberIds);
			if (req.body.visibility) setVisibility(db, id, req.body.visibility);
			if (req.body.special) setSpecial(db, id, true);
			remind(id);
		})();
		reply.code(201);
		return getEvent(id);
	});

	/**
	 * Other copies of the same event (same title, same times) in other calendars: the wall shows one,
	 * so a change made to it is made to all of them. `deleted`: the copies waiting to be deleted with it
	 * (for Undo), instead of the ones still showing.
	 */
	function copiesOf(row: EventRow, deleted = false) {
		return (
			db
				.prepare(
					`SELECT * FROM events WHERE id != ? AND all_day = ? AND start = ? AND end = ?
      AND (sync_state = 'pending_delete') = ?`,
				)
				.all(row.id, row.all_day, row.start, row.end, deleted ? 1 : 0) as EventRow[]
		).filter((r) => titleKey(r.title) === titleKey(row.title));
	}
	/** A Google calendar Sprig can't change (shared read-only, or connected before it could): changed in Google. */
	const googleReadOnly = (calendarId: string) =>
		!!db.prepare(`SELECT 1 FROM calendars WHERE id = ? AND provider = 'google' AND writable = 0`).get(calendarId);
	/** Another app's calendar, read from its link: changed in the app. */
	const isApp = (calendarId: string) =>
		!!db.prepare(`SELECT 1 FROM calendars WHERE id = ? AND provider = 'app'`).get(calendarId);
	/** Why a calendar that can't take changes can't: a phone's (an older build), or iCloud's. */
	const readOnlyWhy = (calendarId: string) =>
		db.prepare(`SELECT 1 FROM calendars WHERE id = ? AND provider = 'phone'`).get(calendarId)
			? PHONE_READ_ONLY
			: isApp(calendarId)
				? APP_READ_ONLY
				: READ_ONLY;
	const writable = (calendarId: string) =>
		!!syncedEdits && !!db.prepare('SELECT 1 FROM calendars WHERE id = ? AND writable = 1').get(calendarId);
	type Details = { title: string; allDay: boolean; start: string; end: string; location?: string | null };
	const details = (x: Details) => ({
		title: x.title.trim(),
		allDay: x.allDay,
		start: x.start,
		end: x.end,
		location: x.location?.trim() || null,
	});
	const rowDetails = (r: EventRow) => ({ ...details({ ...r, allDay: r.all_day === 1 }), timeZone: r.time_zone });

	const RULE_ELSEWHERE = "How it repeats can't be changed here. Change it in its own calendar.";
	const isPhone = (calendarId: string) =>
		!!db.prepare(`SELECT 1 FROM calendars WHERE id = ? AND provider = 'phone'`).get(calendarId);
	/** Where a synced event's rule is changed, while the person waits; null: it can't be (a phone's). */
	function ruleStore(row: EventRow) {
		const cal = db
			.prepare('SELECT id, remote_id, provider, source FROM calendars WHERE id = ?')
			.get(row.calendar_id) as { id: string; remote_id: string; provider: string; source: string | null };
		const store = row.remote_id ? syncedEdits?.store?.(cal.source ?? cal.provider) : null;
		return store ? { cal, store } : null;
	}

	// How an iCloud or Google event repeats, asked of its calendar (nothing here keeps it).
	app.get<{ Params: { id: string } }>('/api/events/:id/rule', async (req, reply): Promise<EventRule> => {
		const row = db.prepare(`${EVENT_SELECT} WHERE e.id = ?`).get(req.params.id) as EventRow | undefined;
		if (!row) return reply.code(404).send({ error: 'Event not found' }) as never;
		if (writable(row.calendar_id) && isPhone(row.calendar_id)) return readPhoneRule(db, row);
		if (row.calendar_id === 'local') return { repeat: row.rule ? JSON.parse(row.rule) : null, why: null };
		const at = writable(row.calendar_id) ? ruleStore(row) : null;
		if (!at) return { repeat: null, why: RULE_ELSEWHERE };
		try {
			return await readEventRule(db, at.store, at.cal, row);
		} catch (err) {
			if (err instanceof RuleError) return reply.code(err.status).send({ error: err.message }) as never;
			throw err;
		}
	});

	// scope "all": a repeating iCloud event's every day (otherwise just the day that was opened).
	app.patch<{ Params: { id: string }; Body: EventPatch }>(
		'/api/events/:id',
		{ schema: { body: schemaOf(EventPatch, { minProperties: 1 }) } },
		async (req, reply) => {
			const row = db.prepare(`${EVENT_SELECT} WHERE e.id = ?`).get(req.params.id) as EventRow | undefined;
			if (!row || (isWallRepeat(row) && row.sync_state === 'pending_delete'))
				return reply.code(404).send({ error: 'Event not found' });
			if (googleReadOnly(row.calendar_id)) return reply.code(409).send({ error: GOOGLE_READ_ONLY });
			if (row.calendar_id !== 'local' && !syncedEdits) return reply.code(409).send({ error: READ_ONLY });
			if (
				ruleWaiting(db, row) &&
				(['title', 'allDay', 'start', 'end', 'location', 'notes', 'repeat'] as const).some((k) => k in req.body)
			)
				return reply.code(409).send({ error: PHONE_WAITING });
			// What's ticked goes along when it's moved.
			const settleTicks = holdTicks(db);
			const answer = (id: string) => {
				settleTicks();
				return getEvent(id);
			};
			const ev: EventFields = {
				title: req.body.title ?? row.title,
				memberIds: req.body.memberIds ?? JSON.parse(row.member_ids),
				allDay: req.body.allDay ?? row.all_day === 1,
				start: req.body.start ?? row.start,
				end: req.body.end ?? row.end,
				location: req.body.location === undefined ? row.location : req.body.location,
				notes: req.body.notes === undefined ? row.notes : req.body.notes?.trim() || null,
				photoId: req.body.photoId === undefined ? row.photo_id : req.body.photoId,
			};
			const err = validateTimes(ev);
			if (err) return reply.code(400).send({ error: err });
			if (!allMembersExist(db, ev.memberIds)) return reply.code(400).send({ error: 'Unknown member' });
			if (!knownPhoto(ev.photoId)) return reply.code(400).send({ error: 'Unknown photo' });
			if (req.body.timeZone && !realZone(req.body.timeZone))
				return reply.code(400).send({ error: 'Unknown time zone' });
			const timeZone = ev.allDay ? null : knownZone(req.body.timeZone);
			const next = { ...details(ev), ...(timeZone ? { timeZone } : {}) };
			// Notes are the opened event's own (not its copies'): changed only when they're being set.
			const notesChange = req.body.notes === undefined ? {} : { notes: ev.notes ?? null };
			// A calendar that can't take changes (a phone on an older build, a shared one): only who it's for and the flyer.
			if (
				row.calendar_id !== 'local' &&
				!writable(row.calendar_id) &&
				Object.keys(diff({ ...rowDetails(row), notes: row.notes }, { ...next, ...notesChange })).length
			)
				return reply.code(409).send({ error: readOnlyWhy(row.calendar_id) });
			if (
				row.calendar_id !== 'local' &&
				req.body.scope === 'all' &&
				req.body.repeat === undefined &&
				row.remote_id?.includes('#')
			) {
				// Every day of a repeating event: a new title or address, and the same move for every day.
				const was = rowDetails(row);
				if (next.allDay !== was.allDay)
					return reply.code(400).send({ error: 'Change all day for every repeat on your phone' });
				const changes: { title?: string; location?: string | null; shiftMs?: number; durationMs?: number } = {};
				if (next.title !== was.title) changes.title = next.title;
				if (next.location !== was.location) changes.location = next.location;
				if (!was.allDay) {
					const shiftMs = Date.parse(next.start) - Date.parse(was.start);
					if (shiftMs) changes.shiftMs = shiftMs;
					const length = Date.parse(next.end) - Date.parse(next.start);
					if (length !== Date.parse(was.end) - Date.parse(was.start)) changes.durationMs = length;
				} else if (next.start !== was.start || next.end !== was.end) {
					return reply.code(400).send({ error: 'Move every day of an all-day repeating event on your phone' });
				}
				if (Object.keys(changes).length) {
					queueSeries(db, row, 'update', changes);
					syncedEdits!.soon();
				}
				// A new one moved before it's sent has other ids for its days: the one that's where this was put.
				const moved = db
					.prepare(
						`SELECT id FROM events WHERE calendar_id = ? AND series_id = ?
             ORDER BY id = ? DESC, start = ? DESC, start LIMIT 1`,
					)
					.get(row.calendar_id, row.series_id, row.id, next.start) as { id: string } | undefined;
				const id = moved?.id ?? row.id;
				if (req.body.memberIds && JSON.stringify(ev.memberIds) !== row.member_ids) assignManually(db, id, ev.memberIds);
				return answer(id);
			}
			// How it repeats: from this day on, so `scope` says nothing.
			const { repeat } = req.body;
			const fields = { ...next, notes: ev.notes ?? null };
			if (row.calendar_id !== 'local' && repeat !== undefined) {
				const phone = writable(row.calendar_id) && isPhone(row.calendar_id);
				const at = !phone && writable(row.calendar_id) ? ruleStore(row) : null;
				if (!at && !phone) return reply.code(409).send({ error: RULE_ELSEWHERE });
				const { title, allDay, start, end, location } = next;
				const day = { title, allDay, start, end, location, notes: ev.notes ?? null, timeZone };
				const changes = diff({ ...rowDetails(row), notes: row.notes }, day);
				const changed = Object.keys(changes).length > 0;
				let done: { id: string; rest: boolean };
				try {
					if (phone) {
						queuePhoneRule(db, row, day, changes, repeat);
						applyPeople(db, row.calendar_id);
						done = { id: row.id, rest: false };
					} else done = await changeEventRule(db, at!.store, at!.cal, row, day, changed, repeat);
				} catch (err) {
					if (err instanceof RuleError) return reply.code(err.status).send({ error: err.message });
					throw err;
				}
				// It only stopped: what else was changed is that day's.
				if (done.rest) queueEdit(db, row, 'update', changes);
				if (req.body.memberIds && JSON.stringify(ev.memberIds) !== row.member_ids)
					assignManually(db, done.id, ev.memberIds);
				if (req.body.photoId !== undefined) setFlyer(db, done.id, ev.photoId ?? null);
				if (done.rest || phone) syncedEdits!.soon();
				else (syncedEdits!.now ?? syncedEdits!.soon)();
				return answer(done.id);
			}
			if (isWallRepeat(row) && repeat !== undefined) {
				const problem = db.transaction(() => {
					const why = changeWallRule(db, row, fields, repeat);
					if (why) return why;
					if (req.body.memberIds) setWallRepeatPeople(db, row.series_id!, ev.memberIds);
					if (req.body.photoId !== undefined) {
						// An ordinary event again keeps its own.
						if (getEvent(row.id).repeats) setFlyer(db, row.id, ev.photoId ?? null);
						else db.prepare('UPDATE events SET photo_id = ? WHERE id = ?').run(ev.photoId ?? null, row.id);
					}
					return null;
				})();
				if (problem) return reply.code(400).send({ error: problem });
				return answer(row.id);
			}
			if (repeat) {
				const problem = repeatProblem(repeat, next);
				if (problem) return reply.code(400).send({ error: problem });
			}
			if (isWallRepeat(row) && req.body.scope === 'all') {
				db.transaction(() => {
					changeWallRepeat(db, row, fields);
					if (req.body.memberIds) setWallRepeatPeople(db, row.series_id!, ev.memberIds);
					if (req.body.photoId !== undefined) setFlyer(db, row.id, ev.photoId ?? null);
				})();
				return answer(row.id);
			}
			// (Not one whose rule waits for its phone: it takes no other change till then.)
			const copies = copiesOf(row).filter((c) => !ruleWaiting(db, c));
			/** Makes the change to one copy: on the wall directly, or queued for iCloud. */
			const change = (r: EventRow) => {
				if (r.calendar_id === 'local') {
					db.prepare(
						`UPDATE events SET title = ?, all_day = ?, start = ?, end = ?, location = ?,
                    time_zone = CASE WHEN ? THEN NULL ELSE COALESCE(?, time_zone) END,
                    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
					).run(
						next.title,
						next.allDay ? 1 : 0,
						next.start,
						next.end,
						next.location,
						next.allDay ? 1 : 0,
						timeZone,
						r.id,
					);
					// Notes and the flyer belong to the one opened, not its copies.
					if (r.id === row.id)
						db.prepare('UPDATE events SET notes = ?, photo_id = ? WHERE id = ?').run(
							ev.notes ?? null,
							isWallRepeat(r) ? null : (ev.photoId ?? null),
							r.id,
						);
				} else if (r.id === row.id || writable(r.calendar_id)) {
					const changes = diff(
						{ ...rowDetails(r), notes: r.notes },
						r.id === row.id ? { ...next, ...notesChange } : next,
					);
					if (Object.keys(changes).length) queueEdit(db, r, 'update', changes);
				}
			};
			db.transaction(() => {
				change(row);
				copies.forEach(change);
				// Who it's for and the flyer are a repeating event's every day's.
				if (isWallRepeat(row)) {
					if (req.body.memberIds) setWallRepeatPeople(db, row.series_id!, ev.memberIds);
					if (req.body.photoId !== undefined) setFlyer(db, row.id, ev.photoId ?? null);
				} else if (row.calendar_id === 'local') {
					setMembers(row.id, ev.memberIds);
					if (repeat) makeWallRepeat(db, row, { ...fields, repeat });
				} else if (req.body.photoId !== undefined) setFlyer(db, row.id, ev.photoId ?? null);
			})();
			if (row.calendar_id !== 'local' || copies.some((c) => c.calendar_id !== 'local')) syncedEdits?.soon();
			// iCloud events: who it's for stays on this display (every repeat).
			if (row.calendar_id !== 'local' && req.body.memberIds && JSON.stringify(ev.memberIds) !== row.member_ids) {
				assignManually(db, row.id, ev.memberIds);
			}
			return answer(row.id);
		},
	);

	// ?scope=all deletes every day of a repeating iCloud event. ?undo=1 is Undo for an event just
	// added: sent straight away, as adding it was.
	app.delete<{ Params: { id: string }; Querystring: { scope?: 'one' | 'all'; undo?: string } }>(
		'/api/events/:id',
		async (req, reply) => {
			const row = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id) as EventRow | undefined;
			if (!row) return reply.code(404).send({ error: 'Event not found' });
			const undo = req.query.undo === '1';
			if (row.calendar_id !== 'local') {
				if (googleReadOnly(row.calendar_id)) return reply.code(409).send({ error: GOOGLE_READ_ONLY });
				if (isApp(row.calendar_id)) return reply.code(409).send({ error: APP_READ_ONLY });
				if (!syncedEdits) return reply.code(409).send({ error: READ_ONLY });
				if (!writable(row.calendar_id)) return reply.code(409).send({ error: readOnlyWhy(row.calendar_id) });
				if (ruleWaiting(db, row)) return reply.code(409).send({ error: PHONE_WAITING });
				// Hidden here now; deleted in iCloud after the Undo window.
				if (req.query.scope === 'all' && row.remote_id?.includes('#')) {
					queueSeries(db, row, 'delete', {}, new Date(), undo ? 0 : undefined);
				} else {
					const wait = undo ? 0 : undefined;
					db.transaction(() => {
						queueEdit(db, row, 'delete', {}, new Date(), wait);
						// Other iCloud copies of it go too (Undo brings them back with it).
						for (const c of copiesOf(row))
							if (c.calendar_id !== 'local' && writable(c.calendar_id) && !ruleWaiting(db, c))
								queueEdit(db, c, 'delete', {}, new Date(), wait);
					})();
				}
				if (undo) (syncedEdits.now ?? syncedEdits.soon)();
				else syncedEdits.soon();
				return reply.code(204).send();
			}
			if (isWallRepeat(row)) {
				db.transaction(() => {
					// Undo for one just added: nothing of it is kept.
					if (undo && req.query.scope === 'all') forgetWallRepeat(db, row.series_id!);
					else removeWallRepeat(db, row, req.query.scope === 'all');
				})();
				return reply.code(204).send();
			}
			db.transaction(() => {
				setVisibility(db, req.params.id, null);
				// One that used to repeat is kept by its series.
				const key = row.series_id ?? row.id;
				dropChecklist(db, key);
				db.prepare('DELETE FROM event_alerts WHERE key = ?').run(`series:local:${key}`);
				db.prepare('DELETE FROM events WHERE id = ?').run(req.params.id);
			})();
			return reply.code(204).send();
		},
	);

	// Undo for deleting an iCloud event, before the delete is sent, or a repeating one kept on this wall.
	app.post<{ Params: { id: string } }>('/api/events/:id/restore', async (req, reply) => {
		const row = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id) as EventRow | undefined;
		if (row && isWallRepeat(row)) {
			if (!db.transaction(() => restoreWallRepeat(db, row))())
				return reply.code(404).send({ error: 'Nothing to undo' });
			return getEvent(row.id);
		}
		if (!row || !cancelDelete(db, row)) return reply.code(404).send({ error: 'Nothing to undo' });
		// Its copies in other calendars, deleted with it, come back too.
		for (const c of copiesOf(row, true)) cancelDelete(db, c);
		return getEvent(row.id);
	});

	// ---- Edits waiting for iCloud ---------------------------------------------------
	/** Edits waiting and conflicts, leaving out conflicts over events this viewer can't see in full. */
	function visibleOutbox(viewer: Viewer | undefined) {
		if (!viewer) return outboxStatus(db);
		const eventOf = db.prepare('SELECT id FROM events WHERE calendar_id = ? AND remote_id = ?');
		return outboxStatus(db, (calendarId, remoteId) => {
			const ev = eventOf.get(calendarId, remoteId) as { id: string } | undefined;
			// Deleted in iCloud: only guardians sort those out.
			return ev ? eventAccess(db, viewer, ev.id) === 'full' : viewer.role === 'guardian';
		});
	}
	app.get('/api/outbox', async (req): Promise<OutboxStatus> => visibleOutbox(req.raw.viewer));

	app.post<{ Params: { id: string }; Body: z.infer<typeof Resolve> }>(
		'/api/outbox/:id/resolve',
		{ schema: { body: schemaOf(Resolve) } },
		async (req, reply) => {
			if (!resolveConflict(db, Number(req.params.id), req.body.keep))
				return reply.code(404).send({ error: 'Already settled' });
			if (req.body.keep === 'mine') syncedEdits?.soon();
			return visibleOutbox(req.raw.viewer);
		},
	);

	// Who sees an event (every repeat of it): everyone, busy or private; null goes back to its calendar's default.
	app.put<{ Params: { id: string }; Body: z.infer<typeof EventVisibility> }>(
		'/api/events/:id/visibility',
		{ schema: { body: schemaOf(EventVisibility) } },
		async (req, reply) => {
			if (!setVisibility(db, req.params.id, req.body.visibility))
				return reply.code(404).send({ error: 'Event not found' });
			return getEvent(req.params.id);
		},
	);

	// Marked special or not (every repeat of it): a countdown on kid mode's Today.
	app.put<{ Params: { id: string }; Body: z.infer<typeof EventSpecial> }>(
		'/api/events/:id/special',
		{ schema: { body: schemaOf(EventSpecial) } },
		async (req, reply) => {
			if (!setSpecial(db, req.params.id, req.body.special)) return reply.code(404).send({ error: 'Event not found' });
			return getEvent(req.params.id);
		},
	);

	// What to bring: the list (every repeat) and its ticks (this time only).
	registerChecklists(app, db, getEvent);

	// Who a synced event is for (none = everyone). Applies to every repeat of it and survives future syncs.
	app.put<{ Params: { id: string }; Body: z.infer<typeof EventPeople> }>(
		'/api/events/:id/people',
		{ schema: { body: schemaOf(EventPeople) } },
		async (req, reply) => {
			if (!allMembersExist(db, req.body.memberIds)) return reply.code(400).send({ error: 'Unknown member' });
			const wall = db
				.prepare(`SELECT series_id FROM events WHERE id = ? AND calendar_id = 'local' AND remote_id LIKE '%#%'`)
				.get(req.params.id) as { series_id: string } | undefined;
			if (wall) setWallRepeatPeople(db, wall.series_id, req.body.memberIds);
			else if (!assignManually(db, req.params.id, req.body.memberIds)) {
				return reply.code(404).send({ error: 'Synced event not found' });
			}
			return getEvent(req.params.id);
		},
	);
}
