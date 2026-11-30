import { describe, expect, it } from 'vitest';
import { cardsPerPage, pageNumbers } from './pages';

describe('pageNumbers', () => {
	it('offers this page and the ones beside it', () => {
		expect(pageNumbers(15, 7)).toEqual([6, 7, 8]);
	});
	it('offers three at either end too', () => {
		expect(pageNumbers(15, 0)).toEqual([0, 1, 2]);
		expect(pageNumbers(15, 14)).toEqual([12, 13, 14]);
	});
	it('offers them all when there are fewer', () => {
		expect([pageNumbers(1, 0), pageNumbers(2, 1)]).toEqual([[0], [0, 1]]);
	});
});

describe('cards to a page', () => {
	it('is whole rows, more on a wider screen', () => {
		expect([1, 2, 3, 4, 5, 6].map(cardsPerPage)).toEqual([8, 8, 15, 20, 25, 24]);
	});
});
