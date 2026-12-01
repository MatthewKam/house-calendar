import { expect, it } from 'vitest';
import { fromLink } from './sameLink';

const book = [
	{ id: 'typed', sourceUrl: null },
	{ id: 'soup', sourceUrl: 'https://www.food.example/soup/' },
	{ id: 'page', sourceUrl: 'https://food.example/recipe?id=7&lang=en' },
];
const id = (url: string) => fromLink(book, url)?.id;

it.each([
	'https://www.food.example/soup/',
	'http://food.example/soup',
	' https://FOOD.example/soup?utm_source=pin&fbclid=x#steps ',
])('%s is the same page', (url) => expect(id(url)).toBe('soup'));

it("keeps what tells pages apart, and doesn't mind what isn't a link", () => {
	expect(id('https://food.example/recipe?lang=en&id=7')).toBe('page');
	expect(id('https://food.example/recipe?id=8&lang=en')).toBeUndefined();
	expect(id('https://food.example/Soup')).toBeUndefined();
	expect(id('https://other.example/soup')).toBeUndefined();
	expect(id('soup')).toBeUndefined();
});
