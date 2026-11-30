import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { DB } from './db.ts';
import { isDay, schemaOf } from './schemas.ts';
import { CaptureRequest, type CaptureOn, type Captured, type Proposal } from '../shared/capture.ts';
import { kidIds } from './privacy.ts';
import { atLocal } from './push.ts';
import { memberAsking } from './shopping.ts';
import { HOUSEHOLD_LIST } from '../shared/tasks.ts';

// Quick capture (docs/quick-capture.md): something said ("remind me to call the dentist Friday at
// 10") or a photo of a flyer becomes proposed list items, events and kid tasks. Nothing is saved
// here: the app shows them as cards, a grown-up checks them, and the app adds the ones kept through
// the usual routes. Sent to Claude: the words or photo, today's date, the family's names (and who's
// a kid) and the list names; nothing from the calendar. A flyer's photo is kept by the app, with the
// events read from it (photos.ts), not here.

/** What Claude found, before names and times are checked. */
const Found = z.object({
	items: z.array(
		z.object({
			kind: z.enum(['item', 'event', 'task']),
			title: z.string(),
			/** item: which list (an existing one, or a new name). */
			list: z.string().nullable(),
			/** YYYY-MM-DD: when it's due (item), on (event), or to do (task). */
			date: z.string().nullable(),
			/** HH:MM, 24-hour, local. */
			time: z.string().nullable(),
			/** event: when it ends, if said. */
			endDate: z.string().nullable(),
			endTime: z.string().nullable(),
			/** Family members' names it's for. */
			people: z.array(z.string()),
			location: z.string().nullable(),
			/** event: other details worth keeping, from a flyer or what was said. */
			notes: z.string().nullable(),
		}),
	),
});
const OldItem = Found.shape.items.element;
/** The same, with task lists: words from an app that knows them. */
const FoundTasks = z.object({
	items: z.array(
		OldItem.extend({
			kind: z.enum(['item', 'event', 'task', 'reminder', 'todo', 'daily']),
			/** daily: its weekdays, 0 = Sunday; null: every day. */
			days: z.array(z.int()).nullable(),
			/** daily: the part of the day, when said ("every night"). */
			part: z.enum(['morning', 'evening']).nullable(),
			/** reminder, todo, daily: for the household together ("remind us", "we"). */
			household: z.boolean(),
		}),
	),
});
type NewItem = z.infer<typeof FoundTasks>['items'][number];
/** One thing found; what's only for task lists may be missing. */
export type Found = (Omit<z.infer<typeof OldItem>, 'kind'> &
	Pick<NewItem, 'kind'> &
	Partial<Pick<NewItem, 'days' | 'part' | 'household'>>)[];

export interface CaptureContext {
	/** Local day and time, and the time zone. */
	today: string;
	now: string;
	timeZone: string;
	/** Who is talking, when known. */
	speaker: string | null;
	family: { name: string; kid: boolean }[];
	lists: string[];
}
/** `tasks`: look for task lists' things too. */
export type CaptureInput = { text: string; tasks?: boolean } | { image: { mediaType: string; data: string } };
/** Reads words or a photo into what it asks for (Claude; replaced in tests). */
export type Understand = (input: CaptureInput, ctx: CaptureContext) => Promise<Found>;

/** A card the app shows (shared/capture.ts). */
export type { Proposal };

const SYSTEM = `You help a busy family add things to their family app from something a parent said, or a photo of
a flyer, invitation, school notice or appointment card. Turn it into a list of things to add:
- "item": something to remember or buy, on one of their lists. A reminder is an item with a date (and a time if
  one is said). Put shopping on the list it names, or the closest existing list ("Groceries" for food); put
  reminders and to-dos on "To do" unless another list is named. A new list name is fine when they ask for one.
- "event": something happening at a time: an appointment, practice, party, school day off. From a flyer, one
  event per date (a flyer with three dates gives three events). No time said: an all-day event.
- "task": something a kid should do on a day ("make sure Sam returns his library book by the 14th" gives a task
  for Sam that day, and also an item reminding the parent). Only for the kids in the family.
Dates are YYYY-MM-DD and times HH:MM (24-hour), in the family's own time; work out "Friday", "tomorrow" and "the
14th" from today's date (the next one coming). "Me" and "I" are the speaker. people: names of family members it's
for, as given; leave it empty when it's for everyone or no one in particular. Keep titles short, the way a person
would write them, without the date or names already in other fields. notes (events only): the other details worth
keeping, as short lines: what to bring or wear, cost, how to RSVP and by when, a contact, a website; null when
there are none. Leave out anything that isn't something to
add; an empty list is fine.`;

/** The same for words from an app with task lists: reminders and to-dos are tasks, not list items. */
const SYSTEM_TASKS = `You help a busy family add things to their family app from something a parent said. Turn it into a list
of things to add:
- "reminder": something a grown-up asks to be reminded of, once ("remind me to call the dentist Friday at 10"). Set
  date and time only when they were said; never make them up.
- "todo": something a grown-up has to do, once, with no reminder asked for ("I need to fix the gate", "I have to
  renew my passport by the 14th": date is the day it's due by).
- "daily": something to do again and again, whether or not they ask to be reminded: days are its weekdays (0 =
  Sunday; null when it's every day), time when a clock time was said, and part when it's "every morning" or "every
  night". Also for a kid ("every night Mia brushes her teeth").
- "item": something to buy or to put on one of their lists ("add milk to Groceries", "we need eggs", "don't forget the
  milk", "remind me to add milk to Groceries", "remind me to buy diapers at Costco" when there's a Costco list). Put
  it on the list they name, or the closest existing list ("Groceries" for food). A new list name is fine when they ask
  for one. Things to do are never items unless they name a list.
- "event": something happening at a time: an appointment, practice, party, school day off. No time said: an all-day
  event.
- "task": something a kid should do once, by a day ("make sure Sam returns his library book by the 14th" gives a task
  for Sam that day, and also a reminder for the parent on that day). Only for the kids in the family.
Dates are YYYY-MM-DD and times HH:MM (24-hour), in the family's own time; work out "Friday", "tomorrow" and "the
14th" from today's date (the next one coming). "Me" and "I" are the speaker: leave people empty for them. people:
names of family members it's for, as given ("remind Sam to…" is for Sam); for "us" and "we", leave it empty and set
household. Keep titles short, the way a person would write them, without the date, the names or "remind me to". notes
(events only): the other details worth keeping, as short lines; null when there are none. Leave out anything that
isn't something to add; an empty list is fine.`;

/** Claude: reads the words or the photo. Sent to the Anthropic API. */
export function claudeUnderstand(client = new Anthropic()): Understand {
	return async (input, ctx) => {
		const context = JSON.stringify(ctx);
		const tasks = 'text' in input && !!input.tasks;
		const response = await client.beta.messages.parse({
			model: 'claude-opus-5-5',
			max_tokens: 8000,
			output_config: { effort: 'low', format: betaZodOutputFormat(tasks ? FoundTasks : Found) },
			betas: ['server-side-fallback-2026-07-01'],
			fallbacks: 'default',
			system: tasks ? SYSTEM_TASKS : SYSTEM,
			messages: [
				{
					role: 'user',
					content:
						'text' in input
							? `${context}\n\nThey said: ${JSON.stringify(input.text)}`
							: [
									{
										type: 'image',
										source: {
											type: 'base64',
											media_type: input.image.mediaType as 'image/jpeg',
											data: input.image.data,
										},
									},
									{ type: 'text', text: `${context}\n\nThis is a photo they took. Find what to add from it.` },
								],
				},
			],
		});
		if (response.stop_reason === 'refusal') throw new Error("Sprig couldn't read that");
		if (!response.parsed_output) throw new Error(`Nothing came back (stop reason: ${response.stop_reason})`);
		return response.parsed_output.items;
	};
}

const TIME = /^(\d{1,2}):(\d{2})$/;
const realDay = (d: string | null): d is string => !!d && isDay(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
const nextDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
/** `day` at `time` (HH:MM) in `tz`, as an instant; null when the time isn't one. */
function instant(day: string, time: string | null, tz: string) {
	const m = time && TIME.exec(time);
	if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
	return new Date(atLocal(day, Number(m[1]), tz, Number(m[2]))).toISOString();
}

const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
/** Only a day said for a reminder: this time. */
const REMIND_AT = '08:00';
const clock = (time: string | null) => {
	const m = time && TIME.exec(time);
	return m && Number(m[1]) < 24 && Number(m[2]) < 60 ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};
const isToDo = (list: string | null) => /^to[ -]?do$/i.test((list ?? '').trim() || 'To do');
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** They said "remind me" (us, a name) and all that was found is one thing for To do: it's a reminder. */
export function remindersFor(found: Found, text: string, names: string[]): Found {
	const [only] = found;
	if (found.length !== 1 || only.kind !== 'item' || !isToDo(only.list)) return found;
	const who = [...names, ...names.map((n) => n.trim().split(/\s+/)[0])];
	const said = new RegExp(`\\bremind (me|us|${who.map(escaped).join('|') || 'me'})(?!\\w)`, 'i').exec(text)?.[1];
	if (!said) return found;
	const lower = said.toLowerCase();
	return [
		{
			...only,
			kind: 'reminder',
			people: lower === 'me' || lower === 'us' ? [] : [said],
			household: lower === 'us',
			days: null,
			part: null,
		},
	];
}

/** Checks what Claude found: names to people, local times to instants; anything that doesn't make sense goes. */
function toProposals(
	found: Found,
	members: { id: string; name: string; kid: boolean }[],
	tz: string,
	lists: string[],
	speaker: string | null,
	now: { today: string; time: string },
): Proposal[] {
	const speaking = members.find((m) => m.id === speaker && !m.kid)?.id ?? null;
	const lower = (s: string) => s.trim().toLowerCase();
	const person = (name: string) =>
		members.find((m) => lower(m.name) === lower(name)) ??
		members.find((m) => lower(m.name).split(/\s+/)[0] === lower(name).split(/\s+/)[0]);
	const listName = (name: string | null) => {
		const wanted = (name ?? '').trim() || 'To do';
		return lists.find((l) => lower(l) === lower(wanted)) ?? wanted.slice(0, 100);
	};
	const out: Proposal[] = [];
	for (const f of found) {
		const title = f.title.trim().replace(/\s+/g, ' ').slice(0, 300);
		if (!title) continue;
		const people = [...new Set(f.people.map(person).filter((m) => !!m))];
		const notes = f.notes?.trim().slice(0, 4000) || null;
		if (f.kind === 'item') {
			const due = realDay(f.date) ? (instant(f.date, f.time, tz) ?? f.date) : null;
			out.push({ kind: 'item', title, list: listName(f.list), due, memberId: people[0]?.id ?? null });
		} else if (f.kind === 'event') {
			if (!realDay(f.date)) continue;
			const start = instant(f.date, f.time, tz);
			const endDay = realDay(f.endDate) && f.endDate >= f.date ? f.endDate : f.date;
			if (start) {
				const end = instant(endDay, f.endTime, tz);
				out.push({
					kind: 'event',
					title,
					allDay: false,
					start,
					end: end && end > start ? end : new Date(Date.parse(start) + 3_600_000).toISOString(),
					memberIds: people.map((m) => m.id),
					location: f.location?.trim() || null,
					notes,
				});
			} else {
				out.push({
					kind: 'event',
					title,
					allDay: true,
					start: f.date,
					end: nextDay(endDay),
					memberIds: people.map((m) => m.id),
					location: f.location?.trim() || null,
					notes,
				});
			}
		} else if (f.kind === 'reminder' || f.kind === 'todo' || f.kind === 'daily') {
			const kid = people.find((m) => m.kid);
			const grownUp = people.find((m) => !m.kid);
			const day = realDay(f.date) ? f.date : null;
			const time = clock(f.time);
			// A kid's one-time thing is a kid task; their reminder is a grown-up's, whoever asked for it.
			if (kid && !grownUp && f.kind === 'todo' && day) {
				out.push({ kind: 'task', title: title.slice(0, 80), memberId: kid.id, day });
				continue;
			}
			// Whose it's about still shows, once it's on a grown-up's list.
			const about = kid && !grownUp && f.kind !== 'daily' ? kid.name.split(/\s+/)[0] : null;
			const named = about && !lower(title).includes(lower(about)) ? `${title} (${about})` : title;
			const household = !!f.household;
			const base = {
				kind: 'todo' as const,
				title: named.slice(0, 80),
				owner: household ? HOUSEHOLD_LIST : (grownUp?.id ?? speaking),
				days: EVERY_DAY,
				part: null,
			};
			if (f.kind === 'daily') {
				const days = [...new Set(f.days ?? [])].filter((d) => d >= 0 && d <= 6).sort();
				out.push({
					...base,
					type: 'daily',
					owner: household ? HOUSEHOLD_LIST : ((grownUp ?? kid)?.id ?? speaking),
					day: null,
					time,
					days: days.length ? days : EVERY_DAY,
					part: f.part ?? null,
				});
			} else if (f.kind === 'todo' && !(day && time)) {
				out.push({ ...base, type: 'task', day, time: null });
			} else {
				// A time alone is its next one; a day alone is 8 AM, unless that's past (then the card asks).
				const on = day ?? (time ? (time > now.time ? now.today : nextDay(now.today)) : null);
				const at = time ?? (day && (day !== now.today || REMIND_AT > now.time) ? REMIND_AT : null);
				out.push({ ...base, type: 'reminder', day: on, time: at });
			}
		} else {
			const kid = people.find((m) => m.kid);
			if (!kid || !realDay(f.date)) continue;
			out.push({ kind: 'task', title, memberId: kid.id, day: f.date });
		}
	}
	return out;
}

/** `now` in time zone `tz`: its day (YYYY-MM-DD) and time (HH:MM). */
function localNow(now: Date, tz: string) {
	const p = Object.fromEntries(
		new Intl.DateTimeFormat('en-CA', {
			timeZone: tz,
			hourCycle: 'h23',
			year: 'numeric',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			weekday: 'long',
		})
			.formatToParts(now)
			.map((x) => [x.type, x.value]),
	);
	return { today: `${p.year}-${p.month}-${p.day}`, now: `${p.weekday} ${p.hour}:${p.minute}` };
}

const realZone = (tz: string) => {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: tz });
		return true;
	} catch {
		return false;
	}
};

export function registerCapture(app: FastifyInstance, db: DB, understand?: Understand) {
	app.get('/api/capture', async (): Promise<CaptureOn> => ({ on: !!understand }));

	// A grown-up's (auth.ts). A photo comes as base64, shrunk on the phone first.
	app.post<{ Body: CaptureRequest }>(
		'/api/capture',
		{ bodyLimit: 8 * 1024 * 1024, schema: { body: schemaOf(CaptureRequest) } },
		async (req, reply) => {
			if (!understand) return reply.code(503).send({ error: 'Saying and snapping need ANTHROPIC_API_KEY in .env' });
			const { text, image, timeZone } = req.body;
			// Task lists are for words, from an app that knows them.
			const tasks = !!req.body.tasks && !!text?.trim();
			if (!text?.trim() && !image) return reply.code(400).send({ error: 'Say something or take a photo' });
			if (!realZone(timeZone)) return reply.code(400).send({ error: 'Unknown time zone' });
			const kids = kidIds(db);
			const members = (
				db.prepare('SELECT id, name FROM members ORDER BY sort_order, created_at').all() as {
					id: string;
					name: string;
				}[]
			).map((m) => ({ ...m, kid: kids.has(m.id) }));
			const lists = (db.prepare('SELECT title FROM lists ORDER BY created_at').all() as { title: string }[]).map(
				(l) => l.title,
			);
			// Signed in, or whose PIN unlocked the screen.
			const speakerId = memberAsking(db, req.raw.viewer);
			const speaker = members.find((m) => m.id === speakerId)?.name ?? null;
			const local = localNow(new Date(), timeZone);
			let found: Found;
			try {
				found = await understand(
					text?.trim() ? { text: text.trim(), ...(tasks ? { tasks } : {}) } : { image: image! },
					{
						...local,
						timeZone,
						speaker,
						family: members.map((m) => ({ name: m.name, kid: m.kid })),
						lists,
					},
				);
			} catch (err) {
				req.log.warn({ err }, 'Capture failed');
				// A key that's wrong or revoked won't come right by trying again.
				const status = (err as { status?: number }).status;
				if (status === 401 || status === 403) {
					return reply
						.code(502)
						.send({ error: "Sprig's Claude key isn't working. Check ANTHROPIC_API_KEY on the server." });
				}
				return reply.code(502).send({ error: "Sprig couldn't work that out just now. Try again in a moment." });
			}
			// An app from before task lists can't show their cards.
			found = tasks
				? remindersFor(
						found,
						text!,
						members.map((m) => m.name),
					)
				: found.filter((f) => f.kind === 'item' || f.kind === 'event' || f.kind === 'task');
			const captured: Captured = {
				proposals: toProposals(found, members, timeZone, lists, speakerId, {
					today: local.today,
					time: local.now.split(' ')[1],
				}),
			};
			return captured;
		},
	);
}
