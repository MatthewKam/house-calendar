/** What a flyer's card can be switched between. */
export type FlyerType = 'event' | 'item' | 'task';

interface Switchable {
	kind: 'event' | 'item' | 'task' | 'todo';
	type: 'daily' | 'reminder' | 'task';
	list: string;
	who: string[];
	/** Who an event was for, kept while it's something else. */
	eventWho?: string[];
}
interface People {
	kids: string[];
	/** Grown-ups, and the household. */
	owners: string[];
	household: string;
	/** Who's signed in, when it's a grown-up. */
	me?: string;
}

export const flyerType = (c: Pick<Switchable, 'kind'>): FlyerType => (c.kind === 'todo' ? 'task' : c.kind);

/** A task for these people (one at most): a kid's is a kid task, anyone else's goes on their task list. */
export const flyerTask = (who: string[], kids: string[]): Pick<Switchable, 'kind' | 'type' | 'who'> => ({
	kind: kids.includes(who[0]) ? 'task' : 'todo',
	type: 'task',
	who: who.slice(0, 1),
});

/**
 * What changes in a card switched to another type. What the new type doesn't use (an event's times and
 * notes, a list) stays in the card, so switching back loses nothing.
 */
export function switchFlyer(c: Switchable, to: FlyerType, p: People): Partial<Switchable> {
	if (to === flyerType(c)) return {};
	const eventWho = c.kind === 'event' ? c.who : c.eventWho;
	const people = c.who.filter((w) => w !== p.household);
	if (to === 'event') return { kind: 'event', who: eventWho ?? people };
	if (to === 'item') return { kind: 'item', list: c.list || 'To do', who: people.slice(0, 1), eventWho };
	const first = c.who.find((w) => p.kids.includes(w) || p.owners.includes(w)) ?? p.me;
	return { ...flyerTask(first ? [first] : [], p.kids), eventWho };
}

/** What a flyer's events start with for these people: "Tayen - ", "Tayen & Kai - ", "Tayen, Kai & Mia - ". */
export function namePrefix(names: string[]) {
	if (!names.length) return '';
	const joined = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} & ${names[names.length - 1]}`;
	return `${joined} - `;
}

/** A title with the prefix in front, unless it starts with it already. */
export function withPrefix(title: string, prefix: string) {
	const p = prefix.trim();
	if (!p) return title;
	return title.toLowerCase().startsWith(p.toLowerCase()) ? title : `${prefix.trimStart()}${title}`;
}
