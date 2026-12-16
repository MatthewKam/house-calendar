import { describe, expect, it, vi } from 'vitest';

vi.mock('./native', () => ({ SERVER: '' }));
const { sharedLink } = await import('./sharedCopy');

const household = '0f8fad5b-d9cb-469f-a165-70867728950e';
const secret = 'Abcdefghijklmnopqrstuvwxyz012-_9';

describe('sharedLink', () => {
	it("knows a Sprig recipe link, with or without the cooking's code", () => {
		expect(sharedLink(`https://sprig-family.com/recipe/${household}/${secret}`)).toEqual({ household, secret });
		expect(sharedLink(` https://sprig-family.com/recipe/${household}/${secret}/#code=482913 `)).toEqual({
			household,
			secret,
		});
	});

	it('leaves other links alone', () => {
		expect(sharedLink('https://www.justonecookbook.com/teriyaki-chicken/')).toBeNull();
		expect(sharedLink(`https://sprig-family.com/recipe/${household}/short`)).toBeNull();
		expect(sharedLink(`https://sprig-family.com/cook/${household}/${secret}`)).toBeNull();
	});
});
