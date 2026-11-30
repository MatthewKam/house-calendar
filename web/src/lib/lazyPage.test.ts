import { describe, expect, it } from 'vitest';
import { startFile } from './lazyPage';

describe('which version of the app it is', () => {
	it('finds the built file a page starts from', () => {
		const html =
			'<link href="/assets/index-Ab1.css"><script type="module" crossorigin src="/assets/index-CEM_w-sq.js">';
		expect(startFile(html)).toBe('/assets/index-CEM_w-sq.js');
		expect(startFile('<script type="module" src="/src/main.tsx">')).toBe(null);
	});
});
