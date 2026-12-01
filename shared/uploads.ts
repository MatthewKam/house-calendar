// What a household has stored (server/uploadLimits.ts), for Settings. No zod here, so the app can use it as it is.

/** GET /api/uploads: the bytes its photos, videos and recipe pictures take, and how many they may. */
export interface UploadsUsed {
	used: number;
	limit: number;
}

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** The biggest video that can be sent, as recorded. */
export const VIDEO_BYTES = 300 * MB;
/** The most of a household's videos waiting to be converted at once (the app sends the rest after). */
export const VIDEOS_WAITING = 3;
export const VIDEO_TOO_BIG = `That video is too big (${VIDEO_BYTES / MB} MB at most). Trim it and try again.`;

/** "310 MB" or "2.1 GB". */
export const sizeText = (bytes: number) =>
	bytes >= GB ? `${Math.round((bytes / GB) * 10) / 10} GB` : `${Math.round(bytes / MB)} MB`;

/** "2.1 GB of 5 GB used". */
export const usedText = (u: UploadsUsed) => `${sizeText(u.used)} of ${sizeText(u.limit)} used`;
