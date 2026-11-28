// A recipe's read-only link (server/recipeShare.ts): anyone with it sees the recipe for two days, and
// with the cook-along code (cook.ts) can cook it together. What the server takes and gives back.

import { z } from 'zod';
import type { RecipeFields } from './recipes.ts';

/** The family's side (GET/POST /api/recipes/:id/share): the link's secret, and until when it shows (ms). */
export interface RecipeShare {
	secret: string;
	until: number;
}

/**
 * What the link opens (GET /api/share/:secret): the recipe, with its main photo and each step's photos
 * at the link's own addresses (no other photos of the dish), until when it shows, and whether someone's
 * cooking it together now (a code would work).
 */
export interface SharedRecipe {
	recipe: RecipeFields & { images: { url: string; step: number | null }[]; coverUrl: string | null };
	until: number;
	cooking: boolean;
}

/** Joining the cooking with its code (POST /api/share/:secret/join): six digits. */
export const ShareJoin = z.strictObject({ code: z.string().regex(/^\d{6}$/) });
export type ShareJoin = z.infer<typeof ShareJoin>;

/** The code was right: the cooking's own secret, for the cook-along page (/api/cook/:secret…). */
export interface ShareJoined {
	cook: string;
}
