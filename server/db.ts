import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { applyPeople } from './people.ts';

export type DB = Database.Database;

/** Starts a migration that rebuilds a table others point at: it runs with foreign keys off (SQLite's way). */
const FOREIGN_KEYS_OFF = '-- foreign keys off';

// Each entry runs once, in order. Never edit a shipped migration; add a new one.
// Each upgrade is SQL, or (when it has to look first) a function that makes the change itself.
type Migration = string | ((db: DB) => void);

const migrations: Migration[] = [
	`
  CREATE TABLE members (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    color       TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  -- A source calendar (local, Google or iCloud) mapped to one member, or to nobody ("Family").
  CREATE TABLE calendars (
    id          TEXT PRIMARY KEY,
    provider    TEXT NOT NULL CHECK (provider IN ('local','google','icloud')),
    remote_id   TEXT,
    name        TEXT NOT NULL,
    member_id   TEXT REFERENCES members(id) ON DELETE SET NULL,
    sync_token  TEXT
  );

  CREATE TABLE events (
    id          TEXT PRIMARY KEY,
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    member_id   TEXT REFERENCES members(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    all_day     INTEGER NOT NULL DEFAULT 0,
    -- Timed events: ISO-8601 UTC instants. All-day events: YYYY-MM-DD, end exclusive.
    start       TEXT NOT NULL,
    end         TEXT NOT NULL,
    remote_id   TEXT,
    etag        TEXT,
    sync_state  TEXT NOT NULL DEFAULT 'synced'
                CHECK (sync_state IN ('synced','pending_create','pending_update','pending_delete')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX events_range ON events(start, end);

  -- Changes made on the wall that still need to reach Google or iCloud.
  CREATE TABLE outbox (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id    TEXT NOT NULL,
    op          TEXT NOT NULL CHECK (op IN ('create','update','delete')),
    attempts    INTEGER NOT NULL DEFAULT 0,
    last_error  TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  CREATE TABLE settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  INSERT INTO calendars (id, provider, name) VALUES ('local', 'local', 'On this display');
  `,
	// Synced calendars are matched by their remote id; sync replaces a calendar's events at once.
	`
  CREATE UNIQUE INDEX calendars_remote ON calendars(provider, remote_id) WHERE remote_id IS NOT NULL;
  CREATE INDEX events_calendar ON events(calendar_id);
  `,
	// Who a synced event is for. Kept per series (one iCloud resource, every repeat of it) and
	// outside the events table, which each sync replaces.
	`
  ALTER TABLE events ADD COLUMN series_id TEXT;

  CREATE TABLE event_people (
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    series_id   TEXT NOT NULL,
    -- NULL means everyone / no one in particular.
    member_id   TEXT REFERENCES members(id) ON DELETE CASCADE,
    source      TEXT NOT NULL CHECK (source IN ('ai', 'manual')),
    -- For AI picks: the family list it chose from. A different list means ask again.
    basis       TEXT,
    PRIMARY KEY (calendar_id, series_id)
  );
  `,
	// Per synced calendar: hide it from the wall, and its color in Apple Calendar (to tell
	// same-named calendars apart). calendars.member_id already links a calendar to a person.
	`
  ALTER TABLE calendars ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE calendars ADD COLUMN color TEXT;
  `,
	// Chores: who does each one and on which weekdays, plus a row per day it was done.
	`
  CREATE TABLE chores (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    -- Weekdays it's due, as digits 0 (Sunday) to 6, e.g. '135' for Mon/Wed/Fri.
    days        TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  CREATE TABLE chore_done (
    chore_id    TEXT NOT NULL REFERENCES chores(id) ON DELETE CASCADE,
    -- YYYY-MM-DD in the display's local time zone.
    day         TEXT NOT NULL,
    done_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (chore_id, day)
  );
  `,
	// Chores for everyone (member_id NULL), so each tick now records who did it. SQLite can't relax
	// NOT NULL in place, so both tables are rebuilt. Order matters: the new tick table points at the
	// new chores table before the old ones are dropped, so no delete cascades into the copied rows.
	`
  CREATE TABLE chores_new (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    -- NULL means everyone in the family does it.
    member_id   TEXT REFERENCES members(id) ON DELETE CASCADE,
    days        TEXT NOT NULL,
    sort_order  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  INSERT INTO chores_new (id, title, member_id, days, sort_order, created_at)
    SELECT id, title, member_id, days, sort_order, created_at FROM chores;

  CREATE TABLE chore_done_new (
    chore_id    TEXT NOT NULL REFERENCES chores_new(id) ON DELETE CASCADE,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    day         TEXT NOT NULL,
    done_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (chore_id, member_id, day)
  );
  INSERT INTO chore_done_new (chore_id, member_id, day, done_at)
    SELECT d.chore_id, c.member_id, d.day, d.done_at FROM chore_done d JOIN chores c ON c.id = d.chore_id;

  DROP TABLE chore_done;
  DROP TABLE chores;
  ALTER TABLE chores_new RENAME TO chores;
  ALTER TABLE chore_done_new RENAME TO chore_done;
  `,
	// Events can be for several people. events.member_id is superseded by event_members (cleared
	// here, kept only because SQLite can't drop a foreign-key column in place), and a series' pick
	// becomes a JSON list of member ids, where [] means everyone / no one in particular.
	`
  CREATE TABLE event_members (
    event_id    TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    PRIMARY KEY (event_id, member_id)
  );
  CREATE INDEX event_members_member ON event_members(member_id);
  INSERT INTO event_members (event_id, member_id) SELECT id, member_id FROM events WHERE member_id IS NOT NULL;
  UPDATE events SET member_id = NULL;

  CREATE TABLE event_people_new (
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    series_id   TEXT NOT NULL,
    member_ids  TEXT NOT NULL DEFAULT '[]',
    source      TEXT NOT NULL CHECK (source IN ('ai', 'manual')),
    basis       TEXT,
    PRIMARY KEY (calendar_id, series_id)
  );
  INSERT INTO event_people_new (calendar_id, series_id, member_ids, source, basis)
    SELECT calendar_id, series_id, CASE WHEN member_id IS NULL THEN '[]' ELSE json_array(member_id) END, source, basis
    FROM event_people;
  DROP TABLE event_people;
  ALTER TABLE event_people_new RENAME TO event_people;
  `,
	// iCloud Reminders, synced by an iPhone Shortcut (Apple offers no API a Raspberry Pi can use).
	// Each phone sends a snapshot of its lists; changes made on the wall wait in reminder_outbox
	// until a phone that has that list applies them. Lists and items are matched by name, because
	// Shortcuts doesn't expose Reminders' internal ids.
	`
  CREATE TABLE reminder_items (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    list        TEXT NOT NULL,
    title       TEXT NOT NULL,
    done        INTEGER NOT NULL DEFAULT 0,
    -- YYYY-MM-DD or an ISO instant, as the phone sent it.
    due         TEXT
  );
  CREATE INDEX reminder_items_list ON reminder_items(list);

  -- Which phone last reported which list, so changes go to a phone that has it.
  CREATE TABLE reminder_devices (
    device      TEXT NOT NULL,
    list        TEXT NOT NULL,
    synced_at   TEXT NOT NULL,
    PRIMARY KEY (device, list)
  );

  CREATE TABLE reminder_outbox (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    op          TEXT NOT NULL CHECK (op IN ('add', 'complete', 'uncomplete')),
    list        TEXT NOT NULL,
    title       TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    -- Handed to this phone; if it doesn't confirm in time, another run can take it.
    claimed_by  TEXT,
    claimed_at  TEXT
  );
  `,
	// "Chores" became "Tasks". Renaming keeps every task and its tick history; foreign keys follow.
	`
  ALTER TABLE chores RENAME TO tasks;
  ALTER TABLE chore_done RENAME TO task_done;
  ALTER TABLE task_done RENAME COLUMN chore_id TO task_id;
  `,
	// Tasks get a time of day, a category, and required-or-extra. Required tasks fill the day's bar;
	// extras earn points, recorded on each tick so later changes to a task don't rewrite history.
	// Existing tasks become everyday, required, any time: the bar works as it did.
	`
  ALTER TABLE tasks ADD COLUMN time TEXT CHECK (time IN ('morning', 'evening'));
  ALTER TABLE tasks ADD COLUMN category TEXT NOT NULL DEFAULT 'everyday'
    CHECK (category IN ('non_negotiable', 'chores', 'everyday', 'bonus'));
  ALTER TABLE tasks ADD COLUMN required INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE tasks ADD COLUMN points INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE task_done ADD COLUMN points INTEGER NOT NULL DEFAULT 0;
  `,
	// "Everyday" is gone: required ones become Daily (also always required), extras become Chores.
	// Each person can have a reward for reaching a number of stars in a month.
	`
  UPDATE tasks SET category = 'non_negotiable' WHERE category = 'everyday' AND required = 1;
  UPDATE tasks SET category = 'chores' WHERE category = 'everyday';
  ALTER TABLE members ADD COLUMN reward_title TEXT;
  ALTER TABLE members ADD COLUMN reward_goal INTEGER;
  `,
	// Rewards get their own table: several per person, each either resetting monthly or counting
	// stars from when it was set until it's earned (then marked as given). The one-per-person
	// reward on members moves here as a monthly reward.
	`
  CREATE TABLE rewards (
    id          TEXT PRIMARY KEY,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    goal        INTEGER NOT NULL CHECK (goal > 0),
    mode        TEXT NOT NULL DEFAULT 'monthly' CHECK (mode IN ('monthly', 'until_reached')),
    -- Local day stars start counting from (for until_reached).
    start_day   TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    -- Set when an earned reward has been handed over; it then drops off the card.
    claimed_at  TEXT
  );
  INSERT INTO rewards (id, member_id, title, goal, mode, start_day)
    SELECT lower(hex(randomblob(16))), id, reward_title, reward_goal, 'monthly', strftime('%Y-%m-01', 'now', 'localtime')
    FROM members WHERE reward_title IS NOT NULL AND reward_goal IS NOT NULL;
  ALTER TABLE members DROP COLUMN reward_title;
  ALTER TABLE members DROP COLUMN reward_goal;
  `,
	// An optional icon (an emoji) shown before a task's name.
	`
  ALTER TABLE tasks ADD COLUMN icon TEXT;
  `,
	// Where an event is (from iCloud's LOCATION, or typed on the wall), for travel times.
	`
  ALTER TABLE events ADD COLUMN location TEXT;
  `,
	// "Time to leave" alerts. Not tied to events by a foreign key: synced events are replaced on
	// every sync (same ids), which would delete the alerts with them.
	`
  CREATE TABLE leave_alerts (
    id            TEXT PRIMARY KEY,
    event_id      TEXT NOT NULL,
    title         TEXT NOT NULL,
    destination   TEXT NOT NULL,
    arrive_by     TEXT NOT NULL,
    minutes_before INTEGER NOT NULL DEFAULT 0,
    drive_minutes INTEGER NOT NULL,
    leave_at      TEXT NOT NULL,
    -- When the wall shows the alert: leave_at minus minutes_before.
    remind_at     TEXT NOT NULL,
    -- Traffic is re-checked once, shortly before leaving.
    refreshed_at  TEXT,
    dismissed_at  TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX leave_alerts_remind ON leave_alerts(remind_at);
  `,
	// Edits to iCloud events made on the wall, waiting to be sent. One row per occurrence: a second
	// edit before sending merges into the first. The wall shows these on top of each sync's snapshot.
	`
  CREATE TABLE event_outbox (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    calendar_id TEXT NOT NULL,
    -- The occurrence: resource URL, plus "#<recurrence id>" for one day of a repeating event.
    remote_id   TEXT NOT NULL,
    op          TEXT NOT NULL CHECK (op IN ('update','delete')),
    -- JSON: the new title / allDay / start / end / location (only what changed).
    changes     TEXT NOT NULL DEFAULT '{}',
    -- JSON: those details as they were when edited here, to spot edits made elsewhere meanwhile.
    before      TEXT NOT NULL,
    -- pending: waiting to send; conflict: changed elsewhere too, waiting for someone to choose.
    state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','conflict')),
    -- JSON: iCloud's details when a conflict was found; null if it was deleted there.
    theirs      TEXT,
    error       TEXT,
    attempts    INTEGER NOT NULL DEFAULT 0,
    -- Not sent before this (the wall's Undo window).
    send_after  TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (calendar_id, remote_id)
  );
  `,
	// New events made on the wall can go to iCloud too ('create'), into calendars that take changes.
	`
  ALTER TABLE calendars ADD COLUMN writable INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE event_outbox_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    calendar_id TEXT NOT NULL,
    remote_id   TEXT NOT NULL,
    op          TEXT NOT NULL CHECK (op IN ('create','update','delete')),
    changes     TEXT NOT NULL DEFAULT '{}',
    -- For a new event, null: there's no iCloud version to compare with.
    before      TEXT NOT NULL,
    state       TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','conflict')),
    theirs      TEXT,
    error       TEXT,
    attempts    INTEGER NOT NULL DEFAULT 0,
    send_after  TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (calendar_id, remote_id)
  );
  INSERT INTO event_outbox_new SELECT * FROM event_outbox;
  DROP TABLE event_outbox;
  ALTER TABLE event_outbox_new RENAME TO event_outbox;
  `,
	// Reminders can be renamed from the wall (to put an icon at the start of an item's name).
	`
  CREATE TABLE reminder_outbox_new (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    op          TEXT NOT NULL CHECK (op IN ('add', 'complete', 'uncomplete', 'rename')),
    list        TEXT NOT NULL,
    title       TEXT NOT NULL,
    -- rename only: the name it gets.
    new_title   TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    claimed_by  TEXT,
    claimed_at  TEXT
  );
  INSERT INTO reminder_outbox_new (id, op, list, title, created_at, claimed_by, claimed_at)
    SELECT id, op, list, title, created_at, claimed_by, claimed_at FROM reminder_outbox;
  DROP TABLE reminder_outbox;
  ALTER TABLE reminder_outbox_new RENAME TO reminder_outbox;
  `,
	// Rewards for several kids together (their stars pooled, or each reaching the goal), ones that
	// start again once given, and a history of every reward earned. rewards.member_id stays as the
	// first kid; reward_members says who it's for.
	`
  CREATE TABLE reward_members (
    reward_id   TEXT NOT NULL REFERENCES rewards(id) ON DELETE CASCADE,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    PRIMARY KEY (reward_id, member_id)
  );
  INSERT INTO reward_members (reward_id, member_id) SELECT id, member_id FROM rewards;
  ALTER TABLE rewards ADD COLUMN team_mode TEXT NOT NULL DEFAULT 'pooled' CHECK (team_mode IN ('pooled', 'each'));
  -- Until-earned rewards that start counting again after they're given.
  ALTER TABLE rewards ADD COLUMN repeats INTEGER NOT NULL DEFAULT 0;
  -- Each time a reward was earned: kept even if the reward is later renamed or deleted.
  CREATE TABLE reward_wins (
    id          TEXT PRIMARY KEY,
    reward_id   TEXT NOT NULL,
    -- Monthly: YYYY-MM. Until earned: the day it started counting.
    period      TEXT NOT NULL,
    title       TEXT NOT NULL,
    -- JSON array of who earned it.
    member_ids  TEXT NOT NULL,
    goal        INTEGER NOT NULL,
    stars       INTEGER NOT NULL,
    -- Local day the goal was reached.
    earned_day  TEXT NOT NULL,
    given_at    TEXT,
    UNIQUE (reward_id, period)
  );
  -- Until-earned rewards already handed over become history.
  INSERT INTO reward_wins (id, reward_id, period, title, member_ids, goal, stars, earned_day, given_at)
    SELECT lower(hex(randomblob(16))), id, start_day, title, json_array(member_id), goal, goal,
      substr(claimed_at, 1, 10), claimed_at FROM rewards WHERE claimed_at IS NOT NULL;
  `,
	// The photo album (and screen saver). Files live in data/photos: <id>.jpg and <id>.thumb.jpg.
	`
  CREATE TABLE photos (
    id            TEXT PRIMARY KEY,
    width         INTEGER NOT NULL,
    height        INTEGER NOT NULL,
    -- When it was taken (or the file's date), as an ISO instant; null if unknown.
    taken_at      TEXT,
    -- Who added it; null once that person is removed.
    member_id     TEXT REFERENCES members(id) ON DELETE SET NULL,
    source        TEXT NOT NULL DEFAULT 'upload' CHECK (source IN ('upload', 'google')),
    in_slideshow  INTEGER NOT NULL DEFAULT 1,
    has_thumb     INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
	// The day's joke, quote and "on this day" events, fetched once a day and kept, so they stay the
	// same all day (and still show if the internet drops).
	`
  CREATE TABLE daily_items (
    day   TEXT NOT NULL,
    kind  TEXT NOT NULL,
    data  TEXT NOT NULL,
    PRIMARY KEY (day, kind)
  );
  `,
	// The family PIN (hashed) and the devices signed in with it.
	`
  CREATE TABLE auth (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    pin_hash  TEXT NOT NULL,
    set_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE sessions (
    -- SHA-256 of the cookie's token, so the database alone can't sign anyone in.
    token_hash  TEXT PRIMARY KEY,
    -- What the device said it is (browser and system), to tell devices apart in Settings.
    label       TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_seen   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
	// A master PIN (hashed): the one that can change the family PIN, and always signs in.
	`
  ALTER TABLE auth ADD COLUMN master_hash TEXT;
  `,
	// Rewards become jars: each kid's stars sit in their bucket until they put them in a jar.
	// Monthly rewards become ordinary jars; every jar starts empty (stars already earned stay in the
	// buckets). A jar can have a deadline; missed ones wait for the kids to move their stars out.
	`
  UPDATE rewards SET mode = 'until_reached';
  ALTER TABLE rewards ADD COLUMN deadline TEXT;
  ALTER TABLE rewards ADD COLUMN missed_at TEXT;
  -- A jar whose deadline passed before it was redeemed: the deadline, kept in its history.
  ALTER TABLE reward_wins ADD COLUMN missed_on TEXT;
  -- Stars a kid put in a jar. win_id is set once the jar fills (they're spent when it's redeemed).
  -- No link to rewards: the rows of redeemed jars stay as history when the jar is deleted.
  CREATE TABLE jar_stars (
    id          TEXT PRIMARY KEY,
    reward_id   TEXT NOT NULL,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    stars       INTEGER NOT NULL CHECK (stars > 0),
    win_id      TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX jar_stars_reward ON jar_stars (reward_id);
  CREATE INDEX jar_stars_member ON jar_stars (member_id);
  `,
	// One-time tasks: due by this day (on the list from when they're added until they're done, or
	// until this day ends). Null for tasks that repeat on their weekdays.
	`
  ALTER TABLE tasks ADD COLUMN due_by TEXT;
  `,
	// Videos in the album: converted on the server (ready = 0 until then), with their length.
	`
  ALTER TABLE photos ADD COLUMN kind TEXT NOT NULL DEFAULT 'photo' CHECK (kind IN ('photo', 'video'));
  ALTER TABLE photos ADD COLUMN seconds REAL;
  ALTER TABLE photos ADD COLUMN ready INTEGER NOT NULL DEFAULT 1;
  `,
	// The parent lock: a device unlocked with the master PIN can change things (until this instant,
	// or 'always' for a parent's own phone).
	`
  ALTER TABLE sessions ADD COLUMN parent_until TEXT;
  `,
	// Google Calendar, connected by each person with their own Google account. A calendar now notes
	// which account it comes from (source: 'icloud', or 'google:<connection id>'), so several
	// accounts sync side by side; a calendar two accounts both see comes from the first.
	`
  CREATE TABLE connections (
    id          TEXT PRIMARY KEY,
    provider    TEXT NOT NULL CHECK (provider IN ('google')),
    member_id   TEXT REFERENCES members(id) ON DELETE CASCADE,
    -- The account's email, to tell connections apart.
    account     TEXT NOT NULL,
    -- The refresh token, encrypted (secrets.ts).
    token       TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (provider, account)
  );
  ALTER TABLE calendars ADD COLUMN source TEXT;
  UPDATE calendars SET source = provider;
  `,
	// iCloud, connected in the app: the Apple ID is the account, and its app-specific password the
	// token (encrypted). Calendars from it are 'icloud:<connection id>'; the .env one stays 'icloud'.
	`
  CREATE TABLE connections_new (
    id          TEXT PRIMARY KEY,
    provider    TEXT NOT NULL CHECK (provider IN ('google','icloud')),
    member_id   TEXT REFERENCES members(id) ON DELETE CASCADE,
    account     TEXT NOT NULL,
    token       TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (provider, account)
  );
  INSERT INTO connections_new SELECT * FROM connections;
  DROP TABLE connections;
  ALTER TABLE connections_new RENAME TO connections;
  `,
	// Stages (stages.ts): a birthdate (YYYY-MM-DD) gives each person a stage; a guardian can choose
	// a different one (null: from the birthdate).
	`
  ALTER TABLE members ADD COLUMN birthdate TEXT;
  ALTER TABLE members ADD COLUMN stage TEXT CHECK (stage IN ('little','early','middle','tween','teen','adult'));
  `,
	// Moments (moments.ts): something good a parent caught, on a local day. `stars`: what it earned
	// (0 for a Little kid's sticker), kept so later stage changes don't change past stars.
	`
  CREATE TABLE moments (
    id          TEXT PRIMARY KEY,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('body','feelings','thinking','helping','myself')),
    note        TEXT,
    stars       INTEGER NOT NULL DEFAULT 0,
    day         TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX moments_day ON moments(day);
  `,
	// Goals (goals.ts): worked on from `started_day`, done when a parent confirms (`done_day`).
	// `library_key`: the starter goal it came from (goalLibrary.ts), null for a parent's own.
	`
  CREATE TABLE goals (
    id          TEXT PRIMARY KEY,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    library_key TEXT,
    title       TEXT NOT NULL,
    emoji       TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('body','feelings','thinking','helping','myself')),
    started_day TEXT NOT NULL,
    done_day    TEXT,
    note        TEXT,
    stars       INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX goals_member ON goals(member_id);
  `,
	// Moments and goals share six activities now (helpful, attitude, bravery, cleanliness, problem
	// solving, self care), each moved to the closest. A parent picks the points: a moment's when it's
	// caught, a goal's (`points`) when it's added, earned as `stars` when it's done. Starter goals a
	// family never uses can be hidden from the library (`hidden_goals`).
	`
  CREATE TABLE moments_new (
    id          TEXT PRIMARY KEY,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('helpful','attitude','bravery','cleanliness','problem_solving','self_care')),
    note        TEXT,
    stars       INTEGER NOT NULL DEFAULT 0,
    day         TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  INSERT INTO moments_new SELECT id, member_id,
    CASE kind WHEN 'helping' THEN 'helpful' WHEN 'feelings' THEN 'attitude' WHEN 'body' THEN 'bravery'
      WHEN 'thinking' THEN 'problem_solving' ELSE 'self_care' END,
    note, stars, day, created_at FROM moments;
  DROP TABLE moments;
  ALTER TABLE moments_new RENAME TO moments;
  CREATE INDEX moments_day ON moments(day);

  CREATE TABLE goals_new (
    id          TEXT PRIMARY KEY,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    library_key TEXT,
    title       TEXT NOT NULL,
    emoji       TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('helpful','attitude','bravery','cleanliness','problem_solving','self_care')),
    started_day TEXT NOT NULL,
    done_day    TEXT,
    note        TEXT,
    points      INTEGER NOT NULL DEFAULT 5,
    stars       INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  INSERT INTO goals_new SELECT id, member_id, library_key, title, emoji,
    CASE kind WHEN 'helping' THEN 'helpful' WHEN 'feelings' THEN 'attitude' WHEN 'body' THEN 'bravery'
      WHEN 'thinking' THEN 'problem_solving' ELSE 'self_care' END,
    started_day, done_day, note, CASE WHEN done_day IS NULL THEN 5 ELSE stars END, stars, created_at FROM goals;
  DROP TABLE goals;
  ALTER TABLE goals_new RENAME TO goals;
  CREATE INDEX goals_member ON goals(member_id);

  CREATE TABLE hidden_goals (library_key TEXT PRIMARY KEY);
  `,
	// A parent's own goals join the family's library (key 'own:<id>'), for any kid, until hidden.
	// Own goals made before this are added, one per name.
	`
  CREATE TABLE own_goals (
    key         TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    emoji       TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('helpful','attitude','bravery','cleanliness','problem_solving','self_care')),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  INSERT INTO own_goals (key, title, emoji, kind)
    SELECT 'own:' || MIN(id), title, emoji, kind FROM goals WHERE library_key IS NULL GROUP BY title;
  UPDATE goals SET library_key = (SELECT key FROM own_goals o WHERE o.title = goals.title) WHERE library_key IS NULL;
  `,
	// Goals are ticked each day now, for their points: what bonus tasks were. Tasks are the required
	// ones, so extras of any kind become goals (category 'bonus'), and goals being worked on become
	// goals on the list every day. Goals already done keep their stars in \`goals\`.
	`
  UPDATE tasks SET category = 'bonus' WHERE required = 0;
  INSERT INTO tasks (id, title, member_id, days, sort_order, time, category, required, points, icon, due_by)
    SELECT id, title, member_id, '0123456', (SELECT COALESCE(MAX(sort_order), -1) FROM tasks) + ROW_NUMBER() OVER (ORDER BY created_at),
      NULL, 'bonus', 0, points, emoji, NULL
    FROM goals WHERE done_day IS NULL;
  DELETE FROM goals WHERE done_day IS NULL;
  `,
	// Potty charts: for each kid on one, a card with a row of punches per step (said I need to go,
	// sat on the potty, went, wiped and flushed, washed hands). A full row is a star; a full card
	// starts the next one.
	`
  CREATE TABLE potty_kids (
    member_id   TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    started_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE potty_cards (
    id          TEXT PRIMARY KEY,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    started_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    finished_at TEXT
  );
  CREATE INDEX potty_cards_member ON potty_cards(member_id);
  CREATE TABLE potty_punches (
    id          TEXT PRIMARY KEY,
    card_id     TEXT NOT NULL REFERENCES potty_cards(id) ON DELETE CASCADE,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    step        TEXT NOT NULL CHECK (step IN ('ask','sit','go','wipe','wash')),
    -- The go row: which it was.
    kind        TEXT CHECK (kind IN ('pee','poo')),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX potty_punches_card ON potty_punches(card_id);
  `,
	// The go row can be both, too.
	`
  CREATE TABLE potty_punches_new (
    id          TEXT PRIMARY KEY,
    card_id     TEXT NOT NULL REFERENCES potty_cards(id) ON DELETE CASCADE,
    member_id   TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    step        TEXT NOT NULL CHECK (step IN ('ask','sit','go','wipe','wash')),
    kind        TEXT CHECK (kind IN ('pee','poo','both')),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  INSERT INTO potty_punches_new (rowid, id, card_id, member_id, step, kind, created_at)
    SELECT rowid, id, card_id, member_id, step, kind, created_at FROM potty_punches;
  DROP TABLE potty_punches;
  ALTER TABLE potty_punches_new RENAME TO potty_punches;
  CREATE INDEX potty_punches_card ON potty_punches(card_id);
  `,
	// Privacy: who sees an event. everyone; busy (others see "Busy" at that time); private (others
	// don't see it). Each calendar has a default; an event (every repeat of it) can have its own.
	`
  ALTER TABLE calendars ADD COLUMN visibility TEXT NOT NULL DEFAULT 'everyone'
    CHECK (visibility IN ('everyone','busy','private'));
  CREATE TABLE event_privacy (
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    -- The series (every repeat), or the event's own id when it doesn't repeat.
    series_key  TEXT NOT NULL,
    visibility  TEXT NOT NULL CHECK (visibility IN ('everyone','busy','private')),
    PRIMARY KEY (calendar_id, series_key)
  );
  `,
	// Lists kept in Sprig itself (no Reminders Shortcut needed). An item can say when (a reminder)
	// and who it's for.
	`
  CREATE TABLE lists (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE list_items (
    id          TEXT PRIMARY KEY,
    list_id     TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    title       TEXT NOT NULL,
    done        INTEGER NOT NULL DEFAULT 0,
    -- When: an instant (a time that day), or YYYY-MM-DD (any time that day). NULL: whenever.
    due         TEXT,
    member_id   TEXT REFERENCES members(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    done_at     TEXT
  );
  CREATE INDEX list_items_list ON list_items(list_id);
  `,
	// Phones and browsers that turned alerts on (push.ts), and which alerts each has had, so none
	// comes twice. The time zone says when "8 AM" is for a reminder that has a day but no time.
	`
  CREATE TABLE push_devices (
    id            TEXT PRIMARY KEY,
    endpoint      TEXT NOT NULL UNIQUE,
    subscription  TEXT NOT NULL,
    member_id     TEXT REFERENCES members(id) ON DELETE CASCADE,
    time_zone     TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE push_sent (
    device_id  TEXT NOT NULL REFERENCES push_devices(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    sent_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (device_id, key)
  );
  `,
	// Notes on Sprig's own events, and the flyer photo an event was read from (Snap it). Flyers are
	// kept with the photos but stay out of the album and screen saver.
	`
  ALTER TABLE events ADD COLUMN notes TEXT;
  ALTER TABLE events ADD COLUMN photo_id TEXT REFERENCES photos(id) ON DELETE SET NULL;
  ALTER TABLE photos ADD COLUMN flyer INTEGER NOT NULL DEFAULT 0;
  `,
	// Learning (learn.ts): on or off and leveling up per kid (a guardian's choice), each kid's level per
	// skill, and the activities they've finished (the day's first earns its star).
	`
  CREATE TABLE learn_kids (
    member_id  TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    enabled    INTEGER NOT NULL DEFAULT 0,
    level_up   INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE learn_levels (
    member_id  TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    skill      TEXT NOT NULL,
    level      INTEGER NOT NULL,
    PRIMARY KEY (member_id, skill)
  );
  CREATE TABLE learn_sessions (
    id         TEXT PRIMARY KEY,
    member_id  TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    day        TEXT NOT NULL,
    skill      TEXT NOT NULL,
    level      INTEGER NOT NULL,
    rounds     INTEGER NOT NULL,
    first_try  INTEGER NOT NULL,
    stars      INTEGER NOT NULL DEFAULT 0,
    done_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  -- At most one star a day.
  CREATE UNIQUE INDEX learn_star_a_day ON learn_sessions(member_id, day) WHERE stars > 0;
  `,
	// Learning's games (learn.ts): the last play (learn_sessions rowid) when each level was set or moved
	// up to, so only plays after count toward moving up again. (learn_levels.skill and
	// learn_sessions.skill now hold the game.)
	`
  ALTER TABLE learn_levels ADD COLUMN since_play INTEGER NOT NULL DEFAULT 0;
  `,
	// Learning's animal noises, recorded by a grown-up (learn.ts): played instead of the built-in ones.
	`
  CREATE TABLE learn_sounds (
    animal     TEXT PRIMARY KEY,
    mime       TEXT NOT NULL,
    audio      BLOB NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
	// Special days a grown-up adds (specialDays.ts), for kid mode's month card: for one kid or all of
	// them, once or every year.
	`
  CREATE TABLE special_days (
    id         TEXT PRIMARY KEY,
    day        TEXT NOT NULL,
    name       TEXT NOT NULL,
    picture    TEXT NOT NULL,
    member_id  TEXT REFERENCES members(id) ON DELETE CASCADE,
    yearly     INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
	// Special days are events now: one marked special (every repeat of it) counts down on kid mode's
	// Today, for the kids it's for. The grown-ups' own list above goes (it was never used).
	`
  DROP TABLE special_days;
  CREATE TABLE event_special (
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    -- The series (every repeat), or the event's own id when it doesn't repeat.
    series_key  TEXT NOT NULL,
    PRIMARY KEY (calendar_id, series_key)
  );
  `,
	// The little ones' games don't move up by themselves: once one would, it's ready, and waits for a
	// grown-up to move it up (learn.ts).
	`
  ALTER TABLE learn_levels ADD COLUMN ready INTEGER NOT NULL DEFAULT 0;
  `,
	// The flyer an iCloud event was read from (Snap it). Sprig's own events keep theirs in
	// events.photo_id; a synced event's row is replaced on every sync, so its flyer is kept here, by
	// its series (every repeat), like event_special. Its notes go to iCloud itself.
	`
  CREATE TABLE event_flyers (
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    series_key  TEXT NOT NULL,
    photo_id    TEXT NOT NULL,
    PRIMARY KEY (calendar_id, series_key)
  );
  `,
	// Learn's daily limit (learnDay.ts): games a day (2 unless a guardian sets it) and an optional time
	// limit per kid; each day, extra games or minutes a grown-up gave, whether a grown-up unlocked or
	// locked it (it opens by itself once the kid's Daily tasks are done), and the time played.
	`
  ALTER TABLE learn_kids ADD COLUMN games_a_day INTEGER NOT NULL DEFAULT 2;
  ALTER TABLE learn_kids ADD COLUMN minutes_a_day INTEGER;
  CREATE TABLE learn_days (
    member_id     TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    day           TEXT NOT NULL,
    extra_games   INTEGER NOT NULL DEFAULT 0,
    extra_minutes INTEGER NOT NULL DEFAULT 0,
    -- 1: a grown-up unlocked it today, 0: locked it, NULL: it opens once the Daily tasks are done.
    open          INTEGER,
    seconds       INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (member_id, day)
  );
  `,
	// What to bring (checklists.ts): an event's checklist, kept by its series (every repeat) like
	// event_special; ticks are kept for one time it happens (its start), so each week starts fresh.
	`
  CREATE TABLE event_checklist (
    id          TEXT PRIMARY KEY,
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    series_key  TEXT NOT NULL,
    title       TEXT NOT NULL,
    picture     TEXT,
    sort_order  INTEGER NOT NULL
  );
  CREATE INDEX event_checklist_series ON event_checklist(calendar_id, series_key);
  CREATE TABLE event_checklist_ticks (
    item_id    TEXT NOT NULL REFERENCES event_checklist(id) ON DELETE CASCADE,
    occurrence TEXT NOT NULL,
    PRIMARY KEY (item_id, occurrence)
  );
  `,
	// A new color asked for someone, waiting for the account holder: one at a time per person.
	`
  CREATE TABLE color_requests (
    member_id  TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
    color      TEXT NOT NULL,
    asked_by   TEXT,
    asked_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
	// Recipes (docs/recipes.md): each one's fields as JSON (shared/recipes.ts RecipeFields), and its
	// pictures, kept as files beside the album's (recipes/<image id>.jpg).
	`
  CREATE TABLE recipes (
    id          TEXT PRIMARY KEY,
    data        TEXT NOT NULL,
    cover_id    TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE recipe_images (
    id          TEXT PRIMARY KEY,
    recipe_id   TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    sort_order  INTEGER NOT NULL
  );
  CREATE INDEX recipe_images_recipe ON recipe_images(recipe_id, sort_order);
  `,
	// A recipe's photos of a step (how it should look by then): the step's place, from 0; null for the
	// recipe's own pictures.
	`
  ALTER TABLE recipe_images ADD COLUMN step INTEGER;
  `,
	// Each time a recipe was cooked (saved after Done cooking: how long it took), and each person's
	// rating of it, out of 5 (the family's average shows).
	`
  CREATE TABLE recipe_cooks (
    id         TEXT PRIMARY KEY,
    recipe_id  TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    minutes    INTEGER NOT NULL,
    cooked_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX recipe_cooks_recipe ON recipe_cooks(recipe_id, cooked_at);
  CREATE TABLE recipe_ratings (
    recipe_id  TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    member_id  TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    stars      INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    rated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (recipe_id, member_id)
  );
  `,
	// Each person's allergies (JSON: names like "peanuts", "milk", or their own), so recipes can flag them.
	`
  ALTER TABLE members ADD COLUMN allergies TEXT NOT NULL DEFAULT '[]';
  `,
	// A recipe's own tags from the family (JSON: "Kid approved", "Freezes well", their own), and notes after
	// cooking ("Used half the sugar"): who wrote each, and when.
	`
  ALTER TABLE recipes ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
  CREATE TABLE recipe_notes (
    id          TEXT PRIMARY KEY,
    recipe_id   TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    member_id   TEXT REFERENCES members(id) ON DELETE SET NULL,
    text        TEXT NOT NULL,
    written_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX recipe_notes_recipe ON recipe_notes(recipe_id, written_at);
  `,
	// Plan ahead (meals.ts): a recipe on a day, and themed days. A planned recipe's prep reminders are
	// ordinary To do items (so they show in Needs you and alert like any), tied to the plan: moved or
	// gone with it.
	`
  CREATE TABLE meal_plans (
    id          TEXT PRIMARY KEY,
    day         TEXT NOT NULL,
    meal        TEXT NOT NULL,
    recipe_id   TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX meal_plans_day ON meal_plans(day);
  CREATE TABLE meal_themes (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    emoji       TEXT NOT NULL,
    weekday     INTEGER NOT NULL,
    meal        TEXT NOT NULL,
    pick_from   TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  ALTER TABLE list_items ADD COLUMN meal_plan_id TEXT REFERENCES meal_plans(id) ON DELETE CASCADE;
  `,
	// Reminders a grown-up sets on a special day, for themselves, every year (specialReminders.ts), each
	// with what to do ("Pick up a present"). A special day is kept by its key (shared/specialDays.ts),
	// since holidays and birthdays aren't rows.
	`
  CREATE TABLE special_reminders (
    id           TEXT PRIMARY KEY,
    member_id    TEXT REFERENCES members(id) ON DELETE CASCADE,
    key          TEXT NOT NULL,
    name         TEXT NOT NULL,
    days_before  INTEGER NOT NULL,
    note         TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
	// A day's plans (dayPlans.ts): a note and a list, by key like special_reminders (one day, or a
	// special day every year); ticks are kept for the day they were ticked on, so each year starts fresh.
	`
  CREATE TABLE day_notes (
    key        TEXT PRIMARY KEY,
    note       TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE day_list (
    id         TEXT PRIMARY KEY,
    key        TEXT NOT NULL,
    title      TEXT NOT NULL,
    picture    TEXT,
    sort_order INTEGER NOT NULL
  );
  CREATE INDEX day_list_key ON day_list(key);
  CREATE TABLE day_list_ticks (
    item_id TEXT NOT NULL REFERENCES day_list(id) ON DELETE CASCADE,
    day     TEXT NOT NULL,
    PRIMARY KEY (item_id, day)
  );
  `,
	// Reminders on an event (series:… keys, every time it repeats) can be hours before it starts.
	`
  ALTER TABLE special_reminders ADD COLUMN hours_before INTEGER;
  `,
	// How long before, as a number and a unit (hours, days, weeks or months); none: on the day.
	`
  ALTER TABLE special_reminders ADD COLUMN amount INTEGER;
  ALTER TABLE special_reminders ADD COLUMN unit TEXT;
  UPDATE special_reminders SET
    amount = CASE WHEN hours_before IS NOT NULL THEN hours_before WHEN days_before = 0 THEN NULL
      WHEN days_before % 7 = 0 THEN days_before / 7 ELSE days_before END,
    unit = CASE WHEN hours_before IS NOT NULL THEN 'hour' WHEN days_before = 0 THEN NULL
      WHEN days_before % 7 = 0 THEN 'week' ELSE 'day' END;
  ALTER TABLE special_reminders DROP COLUMN days_before;
  ALTER TABLE special_reminders DROP COLUMN hours_before;
  `,
	// Who ticked a list item (a member), for the dot beside it; null: not known (or still open).
	`
  ALTER TABLE list_items ADD COLUMN done_by TEXT;
  `,
	// Shopping together (shopping.ts): who's shopping from a list or a recipe (target: list:… or
	// recipe:…) until when (ms), and a recipe's ingredients ticked meanwhile, by their place in it.
	`
  CREATE TABLE shopping (
    target    TEXT NOT NULL,
    -- '' for a device with no one signed in (a key can't be NULL).
    member_id TEXT NOT NULL,
    until     INTEGER NOT NULL,
    PRIMARY KEY (target, member_id)
  );
  CREATE TABLE recipe_ticks (
    recipe_id TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    idx       INTEGER NOT NULL,
    done_by   TEXT,
    PRIMARY KEY (recipe_id, idx)
  );
  `,
	// Cooking together (cook.ts): a link to a recipe (its secret), until when it works (ms), and each
	// person cooking along: their device's own id, name, who they are in the family (if they are),
	// and how far they've got (JSON: shared/cook.ts CookProgress).
	`
  CREATE TABLE cook_rooms (
    id         TEXT PRIMARY KEY,
    secret     TEXT NOT NULL UNIQUE,
    recipe_id  TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    until      INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX cook_rooms_recipe ON cook_rooms(recipe_id);
  CREATE TABLE cook_people (
    room_id   TEXT NOT NULL REFERENCES cook_rooms(id) ON DELETE CASCADE,
    cook_id   TEXT NOT NULL,
    name      TEXT NOT NULL,
    member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
    progress  TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    seen_at   INTEGER NOT NULL,
    PRIMARY KEY (room_id, cook_id)
  );
  `,
	// A list item's section: the recipe it was added for (server/lists.ts), its name. Lines sent from a
	// recipe before this ended "· for <recipe>"; that ending becomes their section.
	`
  ALTER TABLE list_items ADD COLUMN section TEXT;
  UPDATE list_items SET section = substr(title, instr(title, ' · for ') + 7), title = substr(title, 1, instr(title, ' · for ') - 1)
    WHERE instr(title, ' · for ') > 1;
  `,
	// A list sorted by unchecked first (server/lists.ts): ticked items go to the bottom. Off, they stay in place.
	`
  ALTER TABLE lists ADD COLUMN sort_unchecked INTEGER NOT NULL DEFAULT 0;
  `,
	// Calendars read from someone's iPhone (server/phoneCalendars.ts): a 'phone' provider, and each phone that
	// sends them. Rebuilding calendars needs foreign keys off, or dropping it would delete every event.
	`${FOREIGN_KEYS_OFF}
  CREATE TABLE calendars_new (
    id          TEXT PRIMARY KEY,
    provider    TEXT NOT NULL CHECK (provider IN ('local','google','icloud','phone')),
    remote_id   TEXT,
    name        TEXT NOT NULL,
    member_id   TEXT REFERENCES members(id) ON DELETE SET NULL,
    sync_token  TEXT,
    hidden      INTEGER NOT NULL DEFAULT 0,
    color       TEXT,
    writable    INTEGER NOT NULL DEFAULT 1,
    source      TEXT,
    visibility  TEXT NOT NULL DEFAULT 'everyone' CHECK (visibility IN ('everyone','busy','private'))
  );
  INSERT INTO calendars_new (id, provider, remote_id, name, member_id, sync_token, hidden, color, writable, source, visibility)
    SELECT id, provider, remote_id, name, member_id, sync_token, hidden, color, writable, source, visibility FROM calendars;
  DROP TABLE calendars;
  ALTER TABLE calendars_new RENAME TO calendars;
  CREATE UNIQUE INDEX calendars_remote ON calendars(provider, remote_id) WHERE remote_id IS NOT NULL;
  CREATE TABLE phones (
    id         TEXT PRIMARY KEY,
    member_id  TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    last_sync  TEXT NOT NULL
  );
  `,
	// Since when iCloud has refused a password connection's sign-in (sync.ts), by its source ('icloud' for
	// the household from before accounts, icloud:<connection> otherwise): kept through restarts, so after
	// an hour a phone's copy of its calendars can take over (handover.ts).
	`
  CREATE TABLE sync_refused (
    source TEXT PRIMARY KEY,
    since  TEXT NOT NULL
  );
  -- The account a phone's calendar is in on the phone ("iCloud", "Gmail", "On My iPhone"): only its iCloud
  -- ones are the same as a password's.
  ALTER TABLE calendars ADD COLUMN account TEXT;
  `,
	// The upgrade above first came without calendars.account, and databases that took it then (a
	// developer's, at version 68) never got the column: phone calendars' syncs then failed with "table
	// calendars has no column named account". Added here when it's missing.
	(db) => {
		const has = (
			db.prepare("SELECT count(*) AS n FROM pragma_table_info('calendars') WHERE name = 'account'").get() as {
				n: number;
			}
		).n;
		if (!has) db.exec('ALTER TABLE calendars ADD COLUMN account TEXT');
	},
	// Who calendar events are for is no longer picked by AI, only by hand, a calendar's person or the
	// names in a title (people.ts). AI's old picks go, and everything is sorted again that way.
	(db) => {
		db.prepare("DELETE FROM event_people WHERE source = 'ai'").run();
		applyPeople(db);
	},
	// How to wake a phone (Apple's silent push) when a change made in Sprig waits for it (phoneWake.ts).
	`
  ALTER TABLE phones ADD COLUMN wake_token TEXT;
  ALTER TABLE phones ADD COLUMN wake_sandbox INTEGER NOT NULL DEFAULT 0;
  `,
	// Google calls Sprig when a watched calendar changes (googleWatch.ts): one channel per calendar.
	// No resource_id: Google doesn't do it for that calendar; asked again once expires_at has passed.
	`
  CREATE TABLE google_watches (
    channel_id   TEXT PRIMARY KEY,
    source       TEXT NOT NULL,
    calendar     TEXT NOT NULL,
    token        TEXT NOT NULL,
    resource_id  TEXT,
    expires_at   TEXT NOT NULL
  );
  CREATE INDEX google_watches_source ON google_watches(source);
  `,
	// Stars earned in history deleted for being old (retention.ts), still counted in the kid's bucket.
	`ALTER TABLE members ADD COLUMN carried_stars INTEGER NOT NULL DEFAULT 0;`,
	// Cooking together's code (cook.ts): six digits to type on the recipe's read-only link (any going now
	// gets one). And that link (recipeShare.ts): its secret, the recipe, and until when it shows (ms).
	`
  ALTER TABLE cook_rooms ADD COLUMN code TEXT NOT NULL DEFAULT '';
  UPDATE cook_rooms SET code = printf('%06d', abs(random()) % 1000000);
  CREATE TABLE recipe_shares (
    id         TEXT PRIMARY KEY,
    secret     TEXT NOT NULL UNIQUE,
    recipe_id  TEXT NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
    until      INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX recipe_shares_recipe ON recipe_shares(recipe_id);
  `,
	// Alerts on events (eventAlerts.ts): whose ('' with no sign-in), the event's planKey, and how long before.
	`
  CREATE TABLE event_alerts (
    member_id TEXT NOT NULL,
    key       TEXT NOT NULL,
    minutes   INTEGER NOT NULL,
    PRIMARY KEY (member_id, key)
  );
  `,
	// Whether a phone's app can make a repeating event (newer builds; an older one would save just the first day).
	`ALTER TABLE phones ADD COLUMN repeats INTEGER NOT NULL DEFAULT 0;`,
	// Repeating events kept on this wall only (wallRepeats.ts): each day is in events, with this as its series_id.
	`
  CREATE TABLE event_repeats (
    id         TEXT PRIMARY KEY,
    -- JSON: title, times, address and notes as first made or changed for every day, and how it repeats.
    details    TEXT NOT NULL,
    -- The last day its days are made up to (YYYY-MM-DD).
    made_to    TEXT NOT NULL,
    -- All of it deleted: kept a day, for Undo.
    deleted_at TEXT
  );
  `,
	// How a phone's events repeat, as it last sent (PhoneSync.rules: JSON); null: its app can't change that yet.
	`ALTER TABLE phones ADD COLUMN rules TEXT;`,
	// Grown-ups' tasks: one-time ones (`once`, with or without a due day) of a grown-up's stay until they're done
	// (`keep`), and `household` ones are done for everyone by one tick. One already over stays over; half a day's
	// room, since a family's day can end after the server's.
	`
  ALTER TABLE tasks ADD COLUMN once INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN keep INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN household INTEGER NOT NULL DEFAULT 0;
  UPDATE tasks SET once = 1 WHERE due_by IS NOT NULL;
  UPDATE tasks SET keep = 1 WHERE once = 1 AND due_by >= date('now', '-12 hours') AND member_id IN (
    SELECT id FROM members WHERE stage = 'adult'
      OR (stage IS NULL AND (birthdate IS NULL OR birthdate <= date('now', '-18 years'))));
  `,
	// Who has a task list (taskLists.ts): a member's id, or 'household'. To start: every kid, and whoever has a task
	// of their own.
	`
  CREATE TABLE task_lists (
    owner      TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  INSERT INTO task_lists (owner) SELECT id FROM members m
    WHERE (stage IS NOT NULL AND stage != 'adult') OR (stage IS NULL AND birthdate > date('now', '-18 years'))
      OR EXISTS (SELECT 1 FROM tasks t WHERE t.member_id = m.id);
  INSERT INTO task_lists (owner) SELECT 'household' WHERE EXISTS (SELECT 1 FROM tasks WHERE household = 1);
  `,
	// Alerts on tasks (taskAlerts.ts): the time (HH:MM), and when it was last set (a time already past then waits for
	// its next day).
	`
  ALTER TABLE tasks ADD COLUMN alert TEXT;
  ALTER TABLE tasks ADD COLUMN alert_set TEXT;
  `,
	// Lists kept the same as one in someone's Reminders (reminderLinks.ts): the link, and each item on both with
	// how the two last agreed (reminderMerge.ts). An item says when it last changed; a pair says if its item went.
	`
  ALTER TABLE list_items ADD COLUMN updated_at TEXT;
  CREATE TRIGGER list_items_updated AFTER UPDATE OF title, done, due ON list_items
    WHEN OLD.title IS NOT NEW.title OR OLD.done IS NOT NEW.done OR OLD.due IS NOT NEW.due
  BEGIN
    UPDATE list_items SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = NEW.id;
  END;
  CREATE TABLE reminder_links (
    list_id       TEXT PRIMARY KEY REFERENCES lists(id) ON DELETE CASCADE,
    phone         TEXT NOT NULL,
    phone_name    TEXT NOT NULL,
    member_id     TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    calendar_id   TEXT NOT NULL,
    calendar_name TEXT NOT NULL,
    wake_token    TEXT,
    wake_sandbox  INTEGER NOT NULL DEFAULT 0,
    last_sync     TEXT,
    -- Why it stopped: 'access' or 'list'.
    lost          TEXT,
    -- Since when all its reminders have been missing at once.
    emptied_at    TEXT,
    UNIQUE (phone, calendar_id)
  );
  CREATE TABLE reminder_pairs (
    id          TEXT PRIMARY KEY,
    list_id     TEXT NOT NULL REFERENCES reminder_links(list_id) ON DELETE CASCADE,
    -- Not a reference: the pair stays when the item goes, to delete it on the phone too.
    item_id     TEXT NOT NULL,
    reminder_id TEXT,
    title       TEXT NOT NULL,
    done        INTEGER NOT NULL,
    due         TEXT,
    alarm       INTEGER NOT NULL DEFAULT 0,
    sent        TEXT,
    fails       INTEGER NOT NULL DEFAULT 0,
    gone        TEXT
  );
  CREATE INDEX reminder_pairs_list ON reminder_pairs(list_id);
  CREATE INDEX reminder_pairs_item ON reminder_pairs(item_id);
  CREATE TRIGGER list_items_gone AFTER DELETE ON list_items
  BEGIN
    UPDATE reminder_pairs SET gone = CASE WHEN OLD.done THEN 'done' ELSE 'open' END WHERE item_id = OLD.id;
  END;
  `,
	// The time zone a timed event is kept in ("America/Los_Angeles"); null: not known (UTC, or all day).
	`
  ALTER TABLE events ADD COLUMN time_zone TEXT;
  `,
	// Saved pack lists (packLists.ts), and the series whose list is settled: made or taken off by someone,
	// or added by itself (auto).
	`
  CREATE TABLE pack_lists (
    id    TEXT PRIMARY KEY,
    name  TEXT NOT NULL COLLATE NOCASE UNIQUE,
    words TEXT NOT NULL,
    items TEXT NOT NULL
  );
  CREATE TABLE event_packed (
    calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,
    series_key  TEXT NOT NULL,
    auto        INTEGER NOT NULL,
    PRIMARY KEY (calendar_id, series_key)
  );
  INSERT INTO event_packed SELECT DISTINCT calendar_id, series_key, 0 FROM event_checklist;
  `,
	// A reminder at a time other than 8 (HH:MM), with the event's pack list, or set for another grown-up.
	`
  ALTER TABLE special_reminders ADD COLUMN time TEXT;
  ALTER TABLE special_reminders ADD COLUMN pack INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE special_reminders ADD COLUMN set_by TEXT REFERENCES members(id) ON DELETE SET NULL;
  `,
	// An event's list put away on someone's Today until later (specialReminders.ts), this time it happens.
	`
  CREATE TABLE pack_later (
    member_id  TEXT NOT NULL,
    event_id   TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    occurrence TEXT NOT NULL,
    until      TEXT NOT NULL,
    PRIMARY KEY (member_id, event_id)
  );
  `,
	// A reminder is of one thing on an event's list. One that was of the whole list becomes one for each thing
	// on it, sent already where it was. With nothing on the list, it stays the whole list's.
	(db) => {
		// A database made by an early version of the reminders upgrade has no notes: no reminder could be saved.
		if (!db.prepare(`SELECT 1 FROM pragma_table_info('special_reminders') WHERE name = 'note'`).get())
			db.exec('ALTER TABLE special_reminders ADD COLUMN note TEXT');
		db.exec('ALTER TABLE special_reminders ADD COLUMN item_id TEXT REFERENCES event_checklist(id) ON DELETE CASCADE');
		const items = db
			.prepare(
				`SELECT id FROM event_checklist WHERE 'series:' || calendar_id || ':' || series_key = ? ORDER BY sort_order`,
			)
			.pluck();
		const first = db.prepare('UPDATE special_reminders SET item_id = ? WHERE id = ?');
		const copy = db.prepare(
			`INSERT INTO special_reminders (id, member_id, key, name, note, created_at, amount, unit, time, pack, set_by, item_id)
      SELECT ?, member_id, key, name, note, created_at, amount, unit, time, pack, set_by, ? FROM special_reminders WHERE id = ?`,
		);
		const sent = db.prepare(
			`INSERT OR IGNORE INTO push_sent (device_id, key, sent_at)
      SELECT device_id, replace(key, @was, @now), sent_at FROM push_sent WHERE key LIKE 'special:' || @was || ':%'`,
		);
		const whole = db.prepare('SELECT id, key FROM special_reminders WHERE pack = 1').all() as {
			id: string;
			key: string;
		}[];
		for (const r of whole)
			(items.all(r.key) as string[]).forEach((item, i) => {
				if (i === 0) return first.run(item, r.id);
				const id = randomUUID();
				copy.run(id, item, r.id);
				sent.run({ was: r.id, now: id });
			});
	},
	// Several alerts on an event, each grown-up.
	`
  CREATE TABLE event_alerts_new (
    member_id TEXT NOT NULL,
    key       TEXT NOT NULL,
    minutes   INTEGER NOT NULL,
    PRIMARY KEY (member_id, key, minutes)
  );
  INSERT INTO event_alerts_new SELECT member_id, key, minutes FROM event_alerts;
  DROP TABLE event_alerts;
  ALTER TABLE event_alerts_new RENAME TO event_alerts;
  `,
	// What was uploaded in the last day, for the daily limits (uploadLimits.ts): deleting one doesn't give it back.
	`
  CREATE TABLE uploads (
    kind TEXT NOT NULL CHECK (kind IN ('picture', 'video')),
    at   TEXT NOT NULL
  );
  CREATE INDEX uploads_kind ON uploads(kind, at);
  `,
	// Other apps' calendars, read from their links (calendarApps.ts): an 'app' provider, and each app added.
	// Rebuilding calendars needs foreign keys off, or dropping it would delete every event.
	`${FOREIGN_KEYS_OFF}
  CREATE TABLE calendars_new (
    id          TEXT PRIMARY KEY,
    provider    TEXT NOT NULL CHECK (provider IN ('local','google','icloud','phone','app')),
    remote_id   TEXT,
    name        TEXT NOT NULL,
    member_id   TEXT REFERENCES members(id) ON DELETE SET NULL,
    sync_token  TEXT,
    hidden      INTEGER NOT NULL DEFAULT 0,
    color       TEXT,
    writable    INTEGER NOT NULL DEFAULT 1,
    source      TEXT,
    visibility  TEXT NOT NULL DEFAULT 'everyone' CHECK (visibility IN ('everyone','busy','private')),
    account     TEXT
  );
  INSERT INTO calendars_new (id, provider, remote_id, name, member_id, sync_token, hidden, color, writable, source, visibility, account)
    SELECT id, provider, remote_id, name, member_id, sync_token, hidden, color, writable, source, visibility, account FROM calendars;
  DROP TABLE calendars;
  ALTER TABLE calendars_new RENAME TO calendars;
  CREATE UNIQUE INDEX calendars_remote ON calendars(provider, remote_id) WHERE remote_id IS NOT NULL;
  -- Its name and whose it is are its calendar's. The link is encrypted: whoever has it can read the schedule.
  CREATE TABLE calendar_apps (
    id         TEXT PRIMARY KEY,
    app        TEXT NOT NULL,
    name       TEXT NOT NULL,
    link       TEXT NOT NULL,
    time_zone  TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
	// The last forecasts and places found on a map (weather.ts), so a restart during an outage keeps the weather.
	`
  CREATE TABLE weather_saved (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    at    INTEGER NOT NULL
  );
  `,
	// Badges (badges.ts): when each grown-up last saw an event (on Today, or opened), so its alerts that came
	// before stop counting; and the number each iPhone's app icon was last sent, so a change is sent once.
	`
  CREATE TABLE event_seen (
    member_id  TEXT NOT NULL,
    event_id   TEXT NOT NULL,
    seen_at    TEXT NOT NULL,
    PRIMARY KEY (member_id, event_id)
  );
  ALTER TABLE push_devices ADD COLUMN badge INTEGER;
  `,
];

/** `upTo` stops after that many migrations; tests use it to build an older database. */
export function openDb(file: string, upTo = migrations.length): DB {
	if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
	const db = new Database(file);
	db.pragma('journal_mode = WAL');
	db.pragma('foreign_keys = ON');
	migrate(db, upTo);
	return db;
}

function migrate(db: DB, upTo: number) {
	const current = db.pragma('user_version', { simple: true }) as number;
	// Upgraded by newer code (another branch, say): this code's upgrades past `upTo` would be skipped
	// without a word, so say so.
	if (current > migrations.length) {
		console.warn(
			`This database is at version ${current}, but this code only knows ${migrations.length} upgrades. ` +
				"It was probably upgraded by another branch; anything this branch adds since then is missing until that's sorted out.",
		);
	}
	for (let v = current; v < upTo; v++) {
		// Foreign keys can only be switched off outside a transaction; they're checked before it commits.
		const step = migrations[v];
		const keysOff = typeof step === 'string' && step.startsWith(FOREIGN_KEYS_OFF);
		if (keysOff) db.pragma('foreign_keys = OFF');
		try {
			db.transaction(() => {
				if (typeof step === 'string') db.exec(step);
				else step(db);
				if (keysOff && (db.pragma('foreign_key_check') as unknown[]).length > 0) {
					throw new Error(`Upgrade ${v + 1} would leave rows pointing at nothing`);
				}
				db.pragma(`user_version = ${v + 1}`);
			})();
		} finally {
			if (keysOff) db.pragma('foreign_keys = ON');
		}
	}
}
