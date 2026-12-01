/** What the phone's + can add. */
export type QuickKind = 'event' | 'list' | 'good' | 'jar' | 'task' | 'recipe' | 'photo' | 'snap' | 'say';

/** Each page's own action (Today and Settings have none: they show everything). */
export const PAGE_ACTION: Partial<Record<string, QuickKind>> = {
	calendar: 'event',
	tasks: 'task',
	lists: 'list',
	recipes: 'recipe',
	photos: 'photo',
	rewards: 'jar',
};

/**
 * The + menu, top of the stack first: `short` is what it opens with (Snap, Say it, then the page's action
 * nearest the thumb) and `rest` is what More actions shows above those. With no action for the page, or
 * one that isn't allowed here, everything is in `short`; so is a lone other action, as More actions would
 * only hide one thing.
 */
export function quickMenu<A extends { kind: QuickKind }>(actions: A[], first?: QuickKind): { rest: A[]; short: A[] } {
	const own = actions.find((a) => a.kind === first);
	if (!own) return { rest: [], short: actions };
	const always = (a: A) => a.kind === 'snap' || a.kind === 'say';
	const others = actions.filter((a) => a !== own);
	const rest = others.filter((a) => !always(a));
	const short = [...others.filter(always), own];
	return rest.length > 1 ? { rest, short } : { rest: [], short: [...rest, ...short] };
}
