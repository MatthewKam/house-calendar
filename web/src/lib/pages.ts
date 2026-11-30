// Pages of a long list (the recipes): which page numbers to offer in the menu.

/**
 * The pages to offer: all of them when few, else the first, the last and those around this one, with gaps.
 * `narrow` (a phone): only this one between them, so they fit in a line.
 */
export function pageNumbers(count: number, current: number, narrow = false): (number | null)[] {
	if (count <= (narrow ? 5 : 7)) return Array.from({ length: count }, (_, i) => i);
	const around = narrow ? [current] : [current - 1, current, current + 1];
	// At either end there's nothing around this one: the one beside it.
	if (narrow && current === 0) around.push(1);
	if (narrow && current === count - 1) around.unshift(count - 2);
	const near = around.filter((p) => p > 0 && p < count - 1);
	const out: (number | null)[] = [0];
	if (near[0] > 1) out.push(null);
	out.push(...near);
	if (near[near.length - 1] < count - 2) out.push(null);
	out.push(count - 1);
	return out;
}

/** How many cards are a page, by how many fit across: whole rows, so only the last page ends on a part of one. */
export function cardsPerPage(columns: number) {
	if (columns <= 1) return 8;
	return columns * (columns <= 2 || columns >= 6 ? 4 : 5);
}
