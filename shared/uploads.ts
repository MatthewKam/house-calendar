// What a household has stored (server/uploadLimits.ts), for Settings. No zod here, so the app can use it as it is.

/** GET /api/uploads: the bytes its photos, videos and recipe pictures take, and how many they may. */
export interface UploadsUsed {
	used: number;
	limit: number;
}

const GB = 1024 ** 3;
/** "310 MB" or "2.1 GB". */
const size = (bytes: number) =>
	bytes >= GB ? `${Math.round((bytes / GB) * 10) / 10} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;

/** "2.1 GB of 5 GB used". */
export const usedText = (u: UploadsUsed) => `${size(u.used)} of ${size(u.limit)} used`;
