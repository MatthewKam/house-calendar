import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

// The accounts database, shared by every household: who people are (signed in with Apple, Google or
// an emailed code), which households they belong to and as what, invites, and signed-in devices.
// Each household's own data (events, tasks, jars, photos) is in its own SQLite file (db.ts).
//
// Roles: a guardian manages the household and can change anything from their own phone; each
// guardian also sets a PIN, which unlocks the wall (or a kid's device) for changes. A kid can sign in
// with their own account, or use a device added with a code (no account needed). The wall is a
// device added with a code, and needs a guardian's PIN to enter.

export type AccountsDB = Database.Database;

const migrations: string[] = [
	`
  CREATE TABLE users (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    email       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  -- One per way of signing in. Users with the same verified email are the same user.
  CREATE TABLE identities (
    provider    TEXT NOT NULL CHECK (provider IN ('google', 'apple', 'email')),
    subject     TEXT NOT NULL,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email       TEXT,
    PRIMARY KEY (provider, subject)
  );
  CREATE INDEX identities_user ON identities(user_id);

  CREATE TABLE households (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    db_file     TEXT NOT NULL,
    photos_dir  TEXT NOT NULL,
    -- The household that was here before accounts: it keeps the .env integrations (iCloud, Reminders).
    legacy      INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  -- A person in a household (members.id in its database) who can sign in: a guardian with an
  -- account, or a kid with an account or with devices added by code (user_id NULL).
  CREATE TABLE memberships (
    id            TEXT PRIMARY KEY,
    household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    member_id     TEXT NOT NULL,
    user_id       TEXT REFERENCES users(id) ON DELETE SET NULL,
    role          TEXT NOT NULL CHECK (role IN ('guardian', 'kid')),
    -- Guardians: unlocks the wall and kids' devices.
    pin_hash      TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (household_id, member_id)
  );
  CREATE UNIQUE INDEX memberships_user ON memberships(household_id, user_id) WHERE user_id IS NOT NULL;

  -- A one-time code (and link) to join: as a guardian or kid (for a person, existing or new), or as the wall.
  -- With no person, whoever joins picks which person they are (used to claim the household from before accounts).
  CREATE TABLE invites (
    code_hash     TEXT PRIMARY KEY,
    household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL CHECK (kind IN ('guardian', 'kid', 'wall')),
    member_id     TEXT,
    new_name      TEXT,
    expires_at    TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  -- A signed-in device. user: someone's account (in household_id, their current household);
  -- device: a kid's device added by code; wall: the family wall (entered once a guardian's PIN is typed).
  CREATE TABLE sessions (
    token_hash    TEXT PRIMARY KEY,
    kind          TEXT NOT NULL CHECK (kind IN ('user', 'device', 'wall')),
    user_id       TEXT REFERENCES users(id) ON DELETE CASCADE,
    household_id  TEXT REFERENCES households(id) ON DELETE CASCADE,
    membership_id TEXT REFERENCES memberships(id) ON DELETE CASCADE,
    label         TEXT NOT NULL,
    entered       INTEGER NOT NULL DEFAULT 1,
    -- Unlocked for parent changes with a guardian's PIN, until this instant.
    parent_until  TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_seen     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );

  CREATE TABLE email_codes (
    email       TEXT PRIMARY KEY,
    code_hash   TEXT NOT NULL,
    sent_at     TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    tries       INTEGER NOT NULL DEFAULT 0
  );
  `,
	// Which guardian's PIN unlocked a wall or kid's device, to show who it's open for.
	`
  ALTER TABLE sessions ADD COLUMN parent_by TEXT REFERENCES memberships(id) ON DELETE SET NULL;
  `,
	// How many digits a guardian's PIN has, so the number pad can check it as the last one goes in
	// (unknown for PINs set before this).
	`
  ALTER TABLE memberships ADD COLUMN pin_length INTEGER;
  `,
	// The account holder: the guardian who made the household (the first guardian in one from before),
	// who approves changes to people's colors and can hand the role to another guardian.
	`
  ALTER TABLE households ADD COLUMN holder_id TEXT REFERENCES memberships(id) ON DELETE SET NULL;
  UPDATE households SET holder_id = (SELECT m.id FROM memberships m WHERE m.household_id = households.id
    AND m.role = 'guardian' ORDER BY m.created_at, m.rowid LIMIT 1);
  `,
	// Wall mode: a guardian's own device acting as the wall (turned on in Settings, off with a PIN).
	`
  ALTER TABLE sessions ADD COLUMN wall_mode INTEGER NOT NULL DEFAULT 0;
  `,
	// A forgotten PIN: a code emailed to the guardian, to set a new one without the old.
	`
  CREATE TABLE pin_resets (
    membership_id TEXT PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
    code_hash     TEXT NOT NULL,
    sent_at       TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    tries         INTEGER NOT NULL DEFAULT 0
  );
  `,
	// Co-holders: guardians the account holder shares everything the holder does with.
	`
  ALTER TABLE memberships ADD COLUMN co_holder INTEGER NOT NULL DEFAULT 0;
  `,
	// Deleted households' databases, whose backups are still to be cleared from the bucket (server/backups.ts).
	`
  CREATE TABLE gone_backups (
    db_file  TEXT PRIMARY KEY,
    gone_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
	// The site's demo (hosted/demo.ts): a visitor's made-up account, deleted with its household after this.
	`
  ALTER TABLE users ADD COLUMN demo_until TEXT;
  `,
	// Passkeys (hosted/passkeys.ts): Face ID, Touch ID or a phone's screen lock instead of a code. The
	// device keeps the private key; this is its public half, and the count it signs with (a copied key
	// would fall behind).
	`
  CREATE TABLE passkeys (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    public_key  BLOB NOT NULL,
    counter     INTEGER NOT NULL DEFAULT 0,
    transports  TEXT,
    provider    TEXT,
    device      TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    last_used   TEXT
  );
  CREATE INDEX passkeys_user ON passkeys(user_id);
  `,
	// A guardian's consent for their household's children (COPPA, docs/coppa.md): when it was given and from which
	// email (null: not given, or taken back), each time it was given or taken back, and the emailed codes.
	`
  ALTER TABLE households ADD COLUMN child_consent_at TEXT;
  ALTER TABLE households ADD COLUMN child_consent_email TEXT;
  CREATE TABLE child_consent_log (
    household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    action        TEXT NOT NULL CHECK (action IN ('given', 'taken back')),
    email         TEXT,
    at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE consent_codes (
    membership_id TEXT PRIMARY KEY REFERENCES memberships(id) ON DELETE CASCADE,
    code_hash     TEXT NOT NULL,
    sent_at       TEXT NOT NULL,
    expires_at    TEXT NOT NULL,
    tries         INTEGER NOT NULL DEFAULT 0
  );
  `,
	// Crash reports (crashes.ts): each different crash once, with how often it happened, and which households saw it.
	`
  CREATE TABLE crashes (
    fingerprint TEXT PRIMARY KEY,
    source      TEXT NOT NULL CHECK (source IN ('app', 'server')),
    message     TEXT NOT NULL,
    stack       TEXT,
    place       TEXT,
    platform    TEXT,
    version     TEXT,
    device      TEXT,
    count       INTEGER NOT NULL DEFAULT 1,
    first_at    TEXT NOT NULL,
    last_at     TEXT NOT NULL
  );
  CREATE INDEX crashes_last ON crashes(last_at);
  CREATE TABLE crash_households (
    fingerprint  TEXT NOT NULL REFERENCES crashes(fingerprint) ON DELETE CASCADE,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    count        INTEGER NOT NULL DEFAULT 1,
    last_at      TEXT NOT NULL,
    PRIMARY KEY (fingerprint, household_id)
  );
  `,
	// The usage log (usage.ts): counts per household per day, nothing about any one person.
	`
  CREATE TABLE usage_daily (
    day          TEXT NOT NULL,
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    metric       TEXT NOT NULL,
    count        INTEGER NOT NULL,
    PRIMARY KEY (day, household_id, metric)
  );
  `,
	// What asking Claude costs (aiLog.ts): counts, tokens and price per household per day, never what was asked.
	`
  CREATE TABLE ai_daily (
    day           TEXT NOT NULL,
    household_id  TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL,
    calls         INTEGER NOT NULL,
    uses          INTEGER NOT NULL,
    input_tokens  INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cost_micros   INTEGER NOT NULL,
    PRIMARY KEY (day, household_id, kind)
  );
  `,
	// Premium the admin gave a household, and when (plans.ts).
	`ALTER TABLE households ADD COLUMN premium_given_at TEXT;`,
	// When each household asked AI in the last day, for the daily limit (claudeLimit.ts): times only.
	`
  CREATE TABLE ai_asks (
    household_id TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    at           TEXT NOT NULL
  );
  CREATE INDEX ai_asks_household ON ai_asks(household_id, at);
  CREATE INDEX ai_asks_at ON ai_asks(at);
  `,
	// Premium bought through Apple (purchases.ts), by subscription; times are milliseconds, as Apple gives them.
	`
  CREATE TABLE subscriptions (
    original_id       TEXT PRIMARY KEY,
    household_id      TEXT NOT NULL REFERENCES households(id) ON DELETE CASCADE,
    transaction_id    TEXT NOT NULL,
    product           TEXT NOT NULL,
    environment       TEXT NOT NULL,
    purchased_at      INTEGER NOT NULL,
    expires_at        INTEGER NOT NULL,
    signed_at         INTEGER NOT NULL,
    revoked           INTEGER NOT NULL DEFAULT 0,
    auto_renew        INTEGER NOT NULL DEFAULT 1,
    grace_until       INTEGER,
    retrying          INTEGER NOT NULL DEFAULT 0,
    renewal_signed_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX subscriptions_household ON subscriptions(household_id);
  `,
	// The app's tour (web/src/components/tour): when this person saw it (or skipped it). Everyone here before
	// the tour has seen the app already, so only people who join from now on get it on their first visit.
	`
  ALTER TABLE users ADD COLUMN tour_seen_at TEXT;
  UPDATE users SET tour_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');
  `,
];

export function openAccounts(file: string): AccountsDB {
	if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
	const db = new Database(file);
	db.pragma('journal_mode = WAL');
	db.pragma('foreign_keys = ON');
	const current = db.pragma('user_version', { simple: true }) as number;
	for (let v = current; v < migrations.length; v++) {
		db.transaction(() => {
			db.exec(migrations[v]);
			db.pragma(`user_version = ${v + 1}`);
		})();
	}
	return db;
}

/**
 * Households' files are stored relative to the data folder, so the folder can move (to a server, a
 * backup) as a whole. `toStored` makes a path relative when it's inside; `fromStored` resolves it.
 */
export const toStored = (dataDir: string, p: string) => {
	const abs = resolve(dataDir, p);
	return abs.startsWith(resolve(dataDir) + sep) ? relative(dataDir, abs) : abs;
};
export const fromStored = (dataDir: string, p: string) => resolve(dataDir, p);

/** Paths saved before they were relative: made relative now (done on each start; quick when there's nothing to do). */
export function relativizePaths(db: AccountsDB, dataDir: string) {
	const rows = db.prepare('SELECT id, db_file, photos_dir FROM households').all() as {
		id: string;
		db_file: string;
		photos_dir: string;
	}[];
	const update = db.prepare('UPDATE households SET db_file = ?, photos_dir = ? WHERE id = ?');
	for (const r of rows) {
		if (!isAbsolute(r.db_file) && !isAbsolute(r.photos_dir)) continue;
		update.run(toStored(dataDir, r.db_file), toStored(dataDir, r.photos_dir), r.id);
	}
}

export interface HouseholdRow {
	id: string;
	name: string;
	db_file: string;
	photos_dir: string;
	legacy: number;
	holder_id: string | null;
	/** When a guardian gave consent for the household's children (null: not given, or taken back). */
	child_consent_at?: string | null;
	child_consent_email?: string | null;
}
export interface MembershipRow {
	id: string;
	household_id: string;
	member_id: string;
	user_id: string | null;
	role: 'guardian' | 'kid';
	pin_hash: string | null;
	co_holder: number;
}
export interface SessionRow {
	token_hash: string;
	kind: 'user' | 'device' | 'wall';
	user_id: string | null;
	household_id: string | null;
	membership_id: string | null;
	label: string;
	entered: number;
	parent_until: string | null;
	parent_by: string | null;
	wall_mode: number;
	last_seen: string;
	created_at: string;
}
export interface InviteRow {
	code_hash: string;
	household_id: string;
	kind: 'guardian' | 'kid' | 'wall';
	member_id: string | null;
	new_name: string | null;
	expires_at: string;
}
