// Pages of a long list (the recipes): which page numbers to offer in the menu.

/** The pages to offer: this one, the one before and the one after; at either end, the three nearest (all, when fewer). */
export function pageNumbers(count: number, current: number): number[] {
	const first = Math.max(0, Math.min(current - 1, count - 3));
	return Array.from({ length: Math.min(3, count) }, (_, i) => first + i);
}

/** How many cards are a page, by how many fit across: whole rows, so only the last page ends on a part of one. */
export function cardsPerPage(columns: number) {
	if (columns <= 1) return 8;
	return columns * (columns <= 2 || columns >= 6 ? 4 : 5);
}
