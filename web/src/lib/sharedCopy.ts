// Adding someone's shared recipe to your own (server/recipeShare.ts gives it): from its page (SharedRecipe,
// Add to my recipes) or by pasting its link in Add a recipe. The recipe, its main photo and each step's
// photos are copied into your family's recipes through the usual calls: nothing changes on theirs.

import { api, type RecipeImage } from './api';
import { SERVER } from './native';
import { toJpeg } from './recipes';
import { shareBase } from './share';
import type { RecipeFields } from './types';
import type { SharedRecipe } from '../../../shared/share.ts';

/** A recipe link's family and secret (the page's own address, /recipe/<household>/<secret>). */
const LINK = /^https?:\/\/[^/\s]+\/recipe\/([0-9a-f-]{36})\/([A-Za-z0-9_-]{32})\/?(?:#\S*)?$/i;

/** Where a pasted link is Sprig's own recipe link: its family and secret; anything else, null. */
export function sharedLink(url: string): { household: string; secret: string } | null {
	const m = LINK.exec(url.trim());
	return m ? { household: m[1].toLowerCase(), secret: m[2] } : null;
}

/** A shared recipe, ready to add: its words, its main photo, and each step's photos (by step). */
export interface SharedCopy {
	recipe: RecipeFields;
	cover: RecipeImage | null;
	steps: { step: number; image: RecipeImage }[];
}

/** The most photos of a step sent at once (AddImages in shared/recipes.ts). */
const AT_ONCE = 6;

/**
 * The link's recipe and photos as your own would hold them (already read, from its page, or fetched).
 * A photo that won't come is left out.
 */
export async function copyOf(household: string, secret: string, shared?: SharedRecipe): Promise<SharedCopy> {
	const base = shareBase(household, secret);
	const { images, coverUrl, ...recipe } = (shared ?? (await api.sharedRecipe(base))).recipe;
	const picture = async (url: string) => {
		try {
			const res = await fetch(`${SERVER}${base}/${url}`);
			if (!res.ok) return null;
			return await toJpeg(await res.blob(), undefined, 2560);
		} catch {
			return null;
		}
	};
	const [cover, ...steps] = await Promise.all([
		coverUrl ? picture(coverUrl) : null,
		...images.filter((i) => i.step !== null).map((i) => picture(i.url)),
	]);
	const stepOf = images.filter((i) => i.step !== null).map((i) => i.step!);
	return {
		recipe,
		cover,
		steps: steps.flatMap((image, n) => (image ? [{ step: stepOf[n], image }] : [])),
	};
}

/** Each step's photos, added to a recipe just saved. The recipe stays if they can't be (no room): false. */
export async function addStepPhotos(recipeId: string, steps: SharedCopy['steps']) {
	const byStep = new Map<number, RecipeImage[]>();
	for (const { step, image } of steps) byStep.set(step, [...(byStep.get(step) ?? []), image]);
	try {
		for (const [step, all] of byStep)
			for (let i = 0; i < all.length; i += AT_ONCE)
				await api.addRecipeImages(recipeId, all.slice(i, i + AT_ONCE), step);
		return true;
	} catch {
		return false;
	}
}

/** Adds it to your family's recipes as it is (its page's Add to my recipes): the recipe, then the steps' photos. */
export async function addCopy(c: SharedCopy) {
	const saved = await api.addRecipe(c.recipe, c.cover ? [c.cover] : [], c.cover ? 0 : null);
	const photos = await addStepPhotos(saved.id, c.steps);
	return { saved, photos };
}
