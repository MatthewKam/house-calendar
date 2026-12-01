// What Claude read from photos, kept for as long as those photos are (Snap it can go back and pick again):
// reading the same ones twice would cost twice for the same answer. A photo taken again is a new one.

type Kind = 'flyer' | 'recipe';
const kept = new WeakMap<File, { kind: Kind; files: File[]; answer: unknown }[]>();

const same = (a: File[], b: File[]) => a.length === b.length && a.every((f, i) => f === b[i]);

/** What was read from these photos, in this order, as a flyer or a recipe; undefined: not read yet. */
export const alreadyRead = <T>(kind: Kind, files: File[]): T | undefined =>
	kept.get(files[0])?.find((k) => k.kind === kind && same(k.files, files))?.answer as T | undefined;

export function keepRead(kind: Kind, files: File[], answer: unknown) {
	const others = (kept.get(files[0]) ?? []).filter((k) => k.kind !== kind || !same(k.files, files));
	kept.set(files[0], [...others, { kind, files: [...files], answer }]);
}
