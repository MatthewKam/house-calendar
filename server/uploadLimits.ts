import type { FastifyInstance } from 'fastify';
import { readdirSync, statfsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { DB } from './db.ts';
import { VIDEO_BYTES, VIDEOS_WAITING, type UploadsUsed } from '../shared/uploads.ts';
import { SPACE_FULL_TEXT } from '../shared/limits.ts';
import { TWO_DAYS_MS } from './localDay.ts';

// How much may be uploaded: photos, videos and recipe pictures. Every household shares the server's one
// disk, and the databases are on it too, so uploads stop well before it's full.

export const UPLOAD_LIMITS = {
	/** Uploads are refused when they'd leave the disk fuller than this. */
	diskFull: 0.9,
	/**
	 * What a household's photos, videos and recipe pictures may take, in bytes. Set for a 3 GB disk (about
	 * five full households before it's 90% full): raise it when the disk is grown.
	 */
	householdBytes: 500 * 1024 ** 2,
	/** The biggest video, as recorded. */
	videoBytes: VIDEO_BYTES,
	/** A household's videos on their way or waiting to be converted, at most. */
	videosWaiting: VIDEOS_WAITING,
	/** Pictures on one recipe, its steps' too. */
	recipePictures: 30,
	/** Added by a household in a day (its own, from midnight: localDay.ts): photos and recipe pictures, and videos. A backstop: families never get near it. */
	perDay: { picture: 300, video: 20 },
};
export type UploadLimits = typeof UPLOAD_LIMITS;

/** About the most a video takes once converted (45 seconds), however big its recording is. */
const CONVERTED_BYTES = 50 * 1024 * 1024;

/** A disk's size and what's free on it, in bytes; null when it can't be told. */
export type Disk = () => { total: number; free: number } | null;

/** The disk this folder is on. */
export const diskOf =
	(dir: string): Disk =>
	() => {
		try {
			const fs = statfsSync(dir);
			return { total: fs.blocks * fs.bsize, free: fs.bavail * fs.bsize };
		} catch {
			return null;
		}
	};

/** An upload that's refused: the status to answer with, and why, for the family to read. */
export interface Refused {
	status: 413 | 429;
	error: string;
	/** Premium has more of this. */
	premium?: boolean;
}

/** Bytes of the uploads on their way to the disk now, for every household. */
let arriving = 0;

/** The bytes in a household's photos folder, recipe pictures too; recordings waiting to be converted aren't kept. */
function storedIn(dir: string): number {
	let bytes = 0;
	const entries = (() => {
		try {
			return readdirSync(dir, { withFileTypes: true });
		} catch {
			// Not made yet.
			return [];
		}
	})();
	for (const e of entries) {
		const path = join(dir, e.name);
		if (e.isDirectory()) bytes += storedIn(path);
		else if (!e.name.endsWith('.upload')) bytes += statSync(path, { throwIfNoEntry: false })?.size ?? 0;
	}
	return bytes;
}

/** What a household may upload. Without `disk`, the disk isn't checked. */
export function uploadLimits(
	db: DB,
	opts: {
		dir?: string;
		limits?: Partial<UploadLimits>;
		disk?: Disk;
		/** What its plan allows (plans.ts); null: the limit everyone has. */
		planBytes?: () => number | null;
		/** On the Free plan: Premium would make room, so a refusal says so. */
		free?: () => boolean;
	},
) {
	const limits = { ...UPLOAD_LIMITS, ...opts.limits };
	// Counted once, then kept up as files come; counted again after any go (or a video's converted).
	let known: number | null = null;
	const used = () => (known ??= opts.dir ? storedIn(opts.dir) : 0);
	const most = () => opts.planBytes?.() ?? limits.householdBytes;
	const forgetBefore = () => new Date(Date.now() - TWO_DAYS_MS).toISOString();
	return {
		limits,
		/** Why this many more can't be added today (it began then, an ISO time), or null when they can. */
		enough(kind: 'picture' | 'video', today: string, more = 1): Refused | null {
			const { n } = db.prepare('SELECT COUNT(*) AS n FROM uploads WHERE kind = ? AND at > ?').get(kind, today) as {
				n: number;
			};
			if (n + more <= limits.perDay[kind]) return null;
			return {
				status: 429,
				error: `That's a lot of ${kind === 'video' ? 'videos' : 'photos'} for one day. Add the rest tomorrow.`,
			};
		},
		/** This many were added (those from two days ago are forgotten). */
		count(kind: 'picture' | 'video', how = 1) {
			db.prepare('DELETE FROM uploads WHERE at <= ?').run(forgetBefore());
			const add = db.prepare('INSERT INTO uploads (kind, at) VALUES (?, ?)');
			const at = new Date().toISOString();
			for (let i = 0; i < how; i++) add.run(kind, at);
		},
		used,
		/** How much it may store. */
		most,
		/** This many more bytes are stored. */
		added(bytes: number) {
			if (known !== null) known += bytes;
		},
		/** Files went, or came some other way: counted again when next needed. */
		changed() {
			known = null;
		},
		/** Why there's no room for this many more bytes (a video's recording isn't kept), or null when there is. */
		noRoom(bytes: number, kind: 'picture' | 'video' = 'picture'): Refused | null {
			const disk = opts.disk?.();
			if (disk && disk.total - disk.free + arriving + bytes > disk.total * limits.diskFull)
				return { status: 413, error: "Sprig's storage is full right now, so this can't be added. Try again later." };
			const kept = kind === 'video' ? Math.min(bytes, CONVERTED_BYTES) : bytes;
			if (used() + kept > most())
				return {
					status: 413,
					error: SPACE_FULL_TEXT,
					premium: opts.free?.(),
				};
			return null;
		},
		/** Holds room for an upload that takes a while (a video); call what it gives back once it's done. */
		hold(bytes: number) {
			arriving += bytes;
			let held = true;
			return () => {
				if (held) arriving -= bytes;
				held = false;
			};
		},
	};
}
export type Uploads = ReturnType<typeof uploadLimits>;

/** What's stored and how much may be, for Settings. */
export function registerUploads(app: FastifyInstance, uploads: Uploads) {
	app.get('/api/uploads', async (): Promise<UploadsUsed> => ({
		used: uploads.used(),
		limit: uploads.most(),
	}));
}
