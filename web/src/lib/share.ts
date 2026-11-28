// A recipe's read-only link (server/recipeShare.ts): where it is, its calls, and the cooking's code it
// can carry. The page itself: components/recipes/SharedRecipe.tsx.

import { SERVER } from './native';

/** The link's own calls: /api/share/<household>/<secret> (hosted.ts lets them through without signing in). */
export const shareBase = (household: string, secret: string) => `/api/share/${household}/${secret}`;

/**
 * The link to send: the recipe's page on Sprig's site (from the phone app too). Sent while cooking
 * together, it carries the code after # (never sent to the server), so the page has it filled in.
 */
export const recipeLink = (household: string, secret: string, code?: string) =>
	`${SERVER || location.origin}/recipe/${household}/${secret}${code ? `#code=${code}` : ''}`;

/** The code a link came with ('' if none). */
export const codeInLink = () => /(?:^#|&)code=(\d{6})\b/.exec(location.hash)?.[1] ?? '';

/** "482 913": a code in two halves, easier to read out. */
export const codeWords = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
