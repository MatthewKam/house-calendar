import { expect, it } from 'vitest';
import { alreadyRead, keepRead } from './readOnce';

const photo = (name: string) => new File(['x'], name);

it('keeps what was read from the same photos in the same order, flyer and recipe apart', () => {
	const [a, b] = [photo('a'), photo('b')];
	expect(alreadyRead('recipe', [a, b])).toBeUndefined();
	keepRead('recipe', [a, b], 'soup');
	expect(alreadyRead('recipe', [a, b])).toBe('soup');
	expect(alreadyRead('recipe', [a])).toBeUndefined();
	expect(alreadyRead('recipe', [b, a])).toBeUndefined();
	expect(alreadyRead('flyer', [a, b])).toBeUndefined();
	keepRead('flyer', [a], 'fair');
	keepRead('recipe', [a, b], 'stew');
	expect([alreadyRead('flyer', [a]), alreadyRead('recipe', [a, b])]).toEqual(['fair', 'stew']);
	// Taken again: a new photo, even with the same name.
	expect(alreadyRead('flyer', [photo('a')])).toBeUndefined();
});
