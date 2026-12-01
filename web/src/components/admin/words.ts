// How the admin page says things.

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "3h ago", "2d ago". */
export function ago(iso: string | null) {
	if (!iso) return 'never';
	const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
	if (mins < 60) return `${Math.max(1, mins)}m ago`;
	if (mins < 48 * 60) return `${Math.round(mins / 60)}h ago`;
	return `${Math.round(mins / 1440)}d ago`;
}
