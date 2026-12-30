import type { Ingredient, Meal, Recipe } from './types';
import type { RecipeFields, StepHead } from '../../../shared/recipes.ts';
import { scaleStep } from '../../../shared/recipeParse.ts';

// Recipes: amounts as a cook writes them (1 ½ cups, scaled ×½ or ×2), ingredient lines typed back
// into amounts, minutes in words, and pictures made ready to keep (JPEG, the dish cut out for the cover).

const FRACTIONS: [number, string][] = [
	[1 / 8, '⅛'],
	[1 / 4, '¼'],
	[1 / 3, '⅓'],
	[1 / 2, '½'],
	[2 / 3, '⅔'],
	[3 / 4, '¾'],
];

/** For searching: lower case, without accents (jalapeño is found by jalapeno). */
const plain = (words: string) => words.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/**
 * Whether a search finds the recipe: each word typed is in its name, ingredients, meal, protein, vegetables,
 * type or tags. Nothing typed finds them all.
 */
export function matchesSearch(
	r: Pick<Recipe, 'title' | 'ingredients' | 'meal' | 'proteins' | 'vegetables' | 'types' | 'tags'>,
	search: string,
) {
	const all = [
		r.title,
		...r.ingredients.map((i) => i.item),
		r.meal,
		...r.proteins,
		...r.vegetables,
		...r.types,
		...r.tags,
	];
	const text = plain(all.join('\n'));
	return plain(search)
		.split(/\s+/)
		.every((word) => text.includes(word));
}

/**
 * The recipe as text, to send (the phone's own share sheet) or save (a read-only link's Save as text):
 * name, time, ingredients, steps, notes and where it's from.
 */
export function recipeText(r: RecipeFields) {
	const lines = [r.title];
	if (r.totalMinutes) lines.push(`${minutesText(r.totalMinutes)}${r.servings ? ` · serves ${r.servings}` : ''}`);
	lines.push('', 'Ingredients');
	let group: string | null = null;
	for (const i of r.ingredients) {
		if (i.group && i.group !== group) lines.push(`${i.group}:`);
		group = i.group;
		lines.push(`- ${ingredientLine(i)}`);
	}
	lines.push('', 'Steps');
	for (const g of stepGroups(r.steps, r.stepHeads)) {
		if (g.title) lines.push(`${g.title}:`);
		lines.push(...g.steps.map(({ step, n }) => `${n + 1}. ${step}`));
	}
	if (r.notes) lines.push('', r.notes);
	if (r.sourceUrl) lines.push('', r.sourceUrl);
	return lines.join('\n');
}

/** 1.5 → "1 ½", 0.333 → "⅓", 2.4 → "2.4": the nearest kitchen fraction when it's close, else a short decimal. */
export function amountText(n: number) {
	const whole = Math.floor(n + 1e-9);
	const rest = n - whole;
	if (rest < 0.03) return String(whole);
	if (rest > 0.97) return String(whole + 1);
	const near = FRACTIONS.find(([f]) => Math.abs(f - rest) < 0.03);
	if (near) return whole ? `${whole} ${near[1]}` : near[1];
	return String(Math.round(n * 10) / 10);
}

/** One ingredient as a line, its amount scaled ("1 ½ cup soy sauce"); without an amount, just the words ("salt"). */
export function ingredientLine(i: Ingredient, scale = 1) {
	return [i.amount ? amountText(i.amount * scale) : null, i.unit, i.item].filter(Boolean).join(' ');
}

/** A step with its amounts scaled with the recipe (×2: "2 cups flour" reads "4 cups flour"), as a cook writes them. */
export function stepLine(step: string, scale: number, ingredients: Ingredient[]) {
	return scaleStep(
		step,
		scale,
		ingredients.map((i) => i.item),
		amountText,
	);
}

/** Ingredient lines as typed back into amounts: read by the shared recipe reader. */
export { parseIngredients } from '../../../shared/recipeParse.ts';

/** The ingredients as lines to edit: headings ("For the marinade:") where the group changes. */
export function ingredientsText(list: Ingredient[]) {
	const lines: string[] = [];
	let group: string | null = null;
	for (const i of list) {
		if (i.group !== group && i.group) lines.push(`${i.group}:`);
		group = i.group;
		lines.push(ingredientLine(i));
	}
	return lines.join('\n');
}

/**
 * The steps in their groups, as the recipe heads them: each group's heading (null for steps before any)
 * and its steps, each with its place among them all (numbers carry on from group to group).
 */
export function stepGroups(steps: string[], heads: StepHead[] = []) {
	const groups: { title: string | null; from: number; steps: { step: string; n: number }[] }[] = [];
	steps.forEach((step, n) => {
		const head = heads.find((h) => h.at === n);
		if (head || !groups.length) groups.push({ title: head?.title ?? null, from: n, steps: [] });
		groups[groups.length - 1].steps.push({ step, n });
	});
	return groups;
}

/** The steps as lines to edit, one a line, each heading over its steps ending in ":" ("To make the sauce:"). */
export function stepsText(steps: string[], heads: StepHead[] = []) {
	return steps.flatMap((step, at) => [...heads.filter((h) => h.at === at).map((h) => `${h.title}:`), step]).join('\n');
}

/**
 * Step lines as typed back: a short line ending in ":" is a heading over the steps after it (one left at
 * the end, with no step to head, is dropped).
 */
export function parseSteps(text: string): { steps: string[]; stepHeads: StepHead[] } {
	const steps: string[] = [];
	const stepHeads: StepHead[] = [];
	let head: string | null = null;
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line) continue;
		const title = line.replace(/:+$/, '').trim();
		if (line.endsWith(':') && title && title.length <= 80 && title.split(/\s+/).length <= 10) {
			head = title;
			continue;
		}
		if (steps.length >= 60) break;
		if (head && stepHeads.length < 30) stepHeads.push({ at: steps.length, title: head });
		head = null;
		steps.push(line.slice(0, 2000));
	}
	return { steps, stepHeads };
}

/** 25 → "25 min", 90 → "1 hr 30 min", 120 → "2 hr". */
export function minutesText(m: number) {
	if (m < 60) return `${m} min`;
	const h = Math.floor(m / 60);
	return m % 60 ? `${h} hr ${m % 60} min` : `${h} hr`;
}

/** A picture as base64 JPEG, shrunk (from any image, or a box of it: fractions of its width and height). */
export async function toJpeg(
	source: Blob,
	box?: { x: number; y: number; width: number; height: number },
	longest = 1600,
): Promise<{ mediaType: 'image/jpeg'; data: string }> {
	const image = await createImageBitmap(source, { imageOrientation: 'from-image' });
	try {
		const sx = box ? Math.round(box.x * image.width) : 0;
		const sy = box ? Math.round(box.y * image.height) : 0;
		const sw = box ? Math.max(1, Math.round(box.width * image.width)) : image.width;
		const sh = box ? Math.max(1, Math.round(box.height * image.height)) : image.height;
		const scale = Math.min(1, longest / Math.max(sw, sh));
		const canvas = document.createElement('canvas');
		canvas.width = Math.round(sw * scale);
		canvas.height = Math.round(sh * scale);
		canvas.getContext('2d')!.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
		const blob = await new Promise<Blob>((done, fail) =>
			canvas.toBlob((b) => (b ? done(b) : fail(new Error("Couldn't make a JPEG"))), 'image/jpeg', 0.85),
		);
		const bytes = new Uint8Array(await blob.arrayBuffer());
		let raw = '';
		for (let i = 0; i < bytes.length; i += 0x8000) raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		return { mediaType: 'image/jpeg', data: btoa(raw) };
	} finally {
		image.close();
	}
}

/** Base64 (as sent and read back) as a picture again. */
export const fromBase64 = (img: { mediaType: string; data: string }) =>
	new Blob([Uint8Array.from(atob(img.data), (c) => c.charCodeAt(0))], { type: img.mediaType });

/** A recipe's default picture, by its meal: shown when it has no main photo. */
export const mealPicture = (meal: Meal) =>
	({ dinner: '🍲', breakfast: '🥞', lunch: '🥗', side: '🥦', dessert: '🍰', snack: '🥨' })[meal] ?? '🍲';

/** Its main photo: the one picked, else the first of its own (never a step's); none when it's picked to have none. */
export const coverOf = (r: Recipe) =>
	r.noCover ? undefined : (r.images.find((i) => i.id === r.coverId) ?? r.images.find((i) => i.step === null));

/** The family's tags to tap, each with a picture; their own get a label. */
export const COMMON_TAGS: { name: string; emoji: string }[] = [
	{ name: 'Kid approved', emoji: '🧒' },
	{ name: 'Make again', emoji: '🔁' },
	{ name: 'Weeknight', emoji: '🌙' },
	{ name: 'Good for parties', emoji: '🎉' },
	{ name: 'Freezes well', emoji: '🧊' },
	{ name: 'Good leftovers', emoji: '🍱' },
];

/** A tag's picture: the common one's, else a label. */
export const tagEmoji = (tag: string) =>
	COMMON_TAGS.find((t) => t.name.toLowerCase() === tag.toLowerCase())?.emoji ?? '🏷️';

/** When prep ahead starts: "2 days ahead", "a day ahead", "the night before", "4 hours before". */
export function aheadText(h: number) {
	if (h >= 36) return `${Math.round(h / 24)} days ahead`;
	if (h >= 20) return 'a day ahead';
	if (h >= 8) return 'the night before';
	return `${h} ${h === 1 ? 'hour' : 'hours'} before`;
}

/** The longest prep ahead, in hours (0: none). */
export const longestPrep = (r: Recipe) => Math.max(0, ...r.prepAhead.map((p) => p.hoursBefore));

/** Prep that can't be done on the day: from the night before on. */
export const OVERNIGHT = 8;

/** A recipe card's badge for prep the day before or earlier: "🌙 Overnight", "⏳ 2 days ahead". */
export function prepBadge(r: Recipe) {
	const h = longestPrep(r);
	if (h < OVERNIGHT) return null;
	if (h >= 36) return `⏳ ${Math.round(h / 24)} days ahead`;
	if (h >= 20) return '⏳ A day ahead';
	return '🌙 Overnight';
}

/** What was pasted to add a recipe from: a link when that's all it is, else the recipe's own words. */
export function pasted(text: string): { url: string } | { text: string } {
	const all = text.trim();
	return /^https?:\/\/\S+$/i.test(all) ? { url: all } : { text: all };
}
