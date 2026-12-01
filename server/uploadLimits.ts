import { statfsSync } from 'node:fs';

// How much may be uploaded: photos, videos and recipe pictures. Every household shares the server's one
// disk, and the databases are on it too, so uploads stop well before it's full.

export const UPLOAD_LIMITS = {
	/** Uploads are refused when they'd leave the disk fuller than this. */
	diskFull: 0.9,
};
export type UploadLimits = typeof UPLOAD_LIMITS;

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
}

/** Bytes of the uploads on their way to the disk now, for every household. */
let arriving = 0;

/** What a household may upload. Without `disk`, the disk isn't checked. */
export function uploadLimits(opts: { limits?: Partial<UploadLimits>; disk?: Disk }) {
	const limits = { ...UPLOAD_LIMITS, ...opts.limits };
	return {
		limits,
		/** Why there's no room for this many more bytes, or null when there is. */
		noRoom(bytes: number): Refused | null {
			const disk = opts.disk?.();
			if (disk && disk.total - disk.free + arriving + bytes > disk.total * limits.diskFull)
				return { status: 413, error: "Sprig's storage is full right now, so this can't be added. Try again later." };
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
