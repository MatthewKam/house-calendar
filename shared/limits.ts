// What a family is told about its limits, written once for the server and the app. Never "AI": families
// know the features, so the words name them.

/** The features that share a month's (and a day's) limit: server/claudeLimit.ts and plans.ts. */
export const SMART_FEATURES = 'Say it, flyers, recipes and dish ideas';

/** The app warns from this share of a month's limit used. */
export const NEARLY = 0.8;

/** "January 1": the day after this month ends, where the family is. */
export const nextMonthText = (now = new Date()) =>
	new Date(now.getFullYear(), now.getMonth() + 1, 1).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

/** All of a month's limit is used. */
export const monthUsedText = (now = new Date()) =>
	`You've reached this month's limit for ${SMART_FEATURES}. It starts again on ${nextMonthText(now)}.`;

/** Most of a month's limit is used. */
export const monthNearlyText = (left: number) =>
	`You've almost reached this month's limit for ${SMART_FEATURES} (${left} left).`;

/** The day's backstop is reached: it starts again at midnight. */
export const DAY_USED = `You've reached today's limit for ${SMART_FEATURES}. It starts again tomorrow.`;

/** Photo space nearly full: the app warns from this share used. */
export const SPACE_NEARLY = 0.9;
export const SPACE_NEARLY_TEXT =
	"You're reaching your limit for photo uploads. Try making some space before adding more.";
export const SPACE_FULL_TEXT = "Your family's photo space is full. Delete some photos or videos to make room.";

/** The header the app sends its time zone in, so "today" is the family's day. */
export const ZONE_HEADER = 'x-time-zone';
