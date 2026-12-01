// Saved pack lists (server/packLists.ts): what goes in the bag for soccer, swim or a school day, kept to
// use on any event. What the routes take and give back, written once.

import { z } from 'zod';
import { ChecklistInput } from './events.ts';

/** Words in an event's title that add the list to it by itself ("soccer", "football practice"). */
const words = z.array(z.string().min(1).max(40)).max(10);

export const PackItem = z.object({
	title: z.string(),
	/** An emoji, shown to the kids instead of the words. */
	picture: z.string().nullable(),
});

/** A saved list (GET /api/pack-lists; each change answers with them all). */
export const PackList = z.object({
	id: z.string(),
	name: z.string(),
	words: z.array(z.string()),
	items: z.array(PackItem),
});

/** Saves a list (POST /api/pack-lists); one of that name already is replaced. */
export const PackListInput = z.strictObject({
	name: z.string().min(1).max(60),
	words,
	items: ChecklistInput.shape.items,
});
/** Its name and words (PUT /api/pack-lists/:id); what's on it stays. */
export const PackListPatch = z.strictObject({ name: z.string().min(1).max(60), words });

export type PackItem = z.infer<typeof PackItem>;
export type PackList = z.infer<typeof PackList>;
export type PackListInput = z.infer<typeof PackListInput>;
export type PackListPatch = z.infer<typeof PackListPatch>;

/** Spaces and commas as they should be, each word once: "Soccer,  football practice" → two. */
export const toWords = (typed: string) => {
	const seen = new Map<string, string>();
	for (const part of typed.split(',')) {
		const word = part.trim().replace(/\s+/g, ' ').slice(0, 40).trim();
		if (word) seen.set(word.toLowerCase(), word);
	}
	return [...seen.values()].slice(0, 10);
};

/** Whether a title has the word (or words) in it, whole: "swim" is in "Swim lesson", not in "Swimming". */
export function hasWord(title: string, word: string) {
	const plain = word
		.trim()
		.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
		.replace(/\s+/g, '\\s+');
	return !!plain && new RegExp(`(?<![\\p{L}\\p{N}])${plain}(?![\\p{L}\\p{N}])`, 'iu').test(title);
}

/** The list a title calls for: the one with the longest word in it ("swim meet" over "swim"), or none. */
export function listFor(title: string, lists: PackList[]): PackList | null {
	let best: PackList | null = null;
	let length = 0;
	for (const list of lists)
		for (const word of list.words)
			if (word.length > length && hasWord(title, word)) {
				best = list;
				length = word.length;
			}
	return best;
}
