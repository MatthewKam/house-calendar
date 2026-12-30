import { describe, expect, it } from 'vitest';
import {
	amountText,
	ingredientLine,
	ingredientsText,
	matchesSearch,
	minutesText,
	parseIngredients,
	parseSteps,
	pasted,
	recipeText,
	stepGroups,
	stepLine,
	stepsText,
} from './recipes';

describe('recipe amounts', () => {
	it('writes amounts as a cook would, scaled', () => {
		expect([amountText(1.5), amountText(0.333), amountText(2), amountText(0.25 * 2), amountText(2.4)]).toEqual([
			'1 ½',
			'⅓',
			'2',
			'½',
			'2.4',
		]);
		const soy = { group: null, amount: 0.25, unit: 'cup', item: 'soy sauce' };
		expect([
			ingredientLine(soy),
			ingredientLine(soy, 2),
			ingredientLine({ ...soy, amount: null, unit: null, item: 'salt' }),
			// No amount (0 too): just the words, never "0".
			ingredientLine({ ...soy, amount: 0, unit: null, item: 'green onions, to serve' }),
		]).toEqual(['¼ cup soy sauce', '½ cup soy sauce', 'salt', 'green onions, to serve']);
	});

	it('reads typed lines back into amounts, with headings', () => {
		const typed =
			'For the marinade:\n1/4 cup soy sauce\n1 ½ tbsp sugar\n3 cloves garlic\n\nFor the beef:\n2 lb ribeye\n0 pepper\nsalt to taste';
		const list = parseIngredients(typed);
		expect(list).toEqual([
			{ group: 'For the marinade', amount: 0.25, unit: 'cup', item: 'soy sauce' },
			{ group: 'For the marinade', amount: 1.5, unit: 'tbsp', item: 'sugar' },
			{ group: 'For the marinade', amount: 3, unit: 'cloves', item: 'garlic' },
			{ group: 'For the beef', amount: 2, unit: 'lb', item: 'ribeye' },
			{ group: 'For the beef', amount: null, unit: null, item: 'pepper' },
			{ group: 'For the beef', amount: null, unit: null, item: 'salt to taste' },
		]);
		// And back to lines the same way.
		expect(parseIngredients(ingredientsText(list))).toEqual(list);
		expect([minutesText(25), minutesText(90), minutesText(120)]).toEqual(['25 min', '1 hr 30 min', '2 hr']);
	});
});

describe('scaled steps', () => {
	const ingredients = [
		{ group: null, amount: 2, unit: 'cup', item: 'flour' },
		{ group: null, amount: 3, unit: null, item: 'large eggs' },
		{ group: null, amount: 2, unit: 'cloves', item: 'garlic' },
	];
	it('scale the amounts in a step with the recipe', () => {
		expect(stepLine('Whisk 2 cups flour with 1 ½ tsp salt.', 2, ingredients)).toBe(
			'Whisk 4 cups flour with 3 tsp salt.',
		);
		expect(stepLine('Beat in 3 eggs, then 1/2 cup milk.', 2, ingredients)).toBe('Beat in 6 eggs, then 1 cup milk.');
		expect(stepLine('Add 2-3 cloves garlic.', 0.5, ingredients)).toBe('Add 1-1 ½ cloves garlic.');
		expect(stepLine('Stir in 2 tbsp. butter', 3, ingredients)).toBe('Stir in 6 tbsp. butter');
	});
	it('leave times, heat, sizes and cuts as written', () => {
		const step =
			'Bake at 350°F in a 9x13 pan for 25 minutes; cut into 1-inch strips, then into 4 pieces, 1 of the eggs.';
		expect(stepLine(step, 2, ingredients)).toBe(step);
		expect(stepLine('Add 2 cups flour.', 1, ingredients)).toBe('Add 2 cups flour.');
	});
});

describe('pasting a recipe', () => {
	it('takes a lone link as a link, and anything else as the recipe itself', () => {
		expect(pasted(' https://food.example/bulgogi\n')).toEqual({ url: 'https://food.example/bulgogi' });
		expect(pasted('Bulgogi\nhttps://food.example/bulgogi')).toEqual({ text: 'Bulgogi\nhttps://food.example/bulgogi' });
		expect(pasted('https://food.example/bulgogi use less sugar')).toEqual({
			text: 'https://food.example/bulgogi use less sugar',
		});
	});
});

describe('searching recipes', () => {
	const stew = {
		title: 'Kimchi Stew',
		ingredients: [{ group: null, amount: 1, unit: null, item: 'jalapeño' }],
		meal: 'dinner' as const,
		proteins: ['pork'],
		vegetables: ['cabbage'],
		types: ['korean'],
		tags: ['Kid approved'],
	};
	it('finds by name, ingredient, kind or tag, every word, in any order', () => {
		for (const found of ['', '  ', 'kim', 'STEW kimchi', 'jalapeno', 'Korean pork', ' kid ', 'cabbage'])
			expect(matchesSearch(stew, found), found).toBe(true);
		for (const not of ['beef', 'kimchi beef']) expect(matchesSearch(stew, not), not).toBe(false);
	});
});

describe('step headings, as typed', () => {
	it('show as lines ending in ":" over their steps, and read back the same', () => {
		const steps = ['Whisk the sauce.', 'Sear the chicken.', 'Glaze it.'];
		const stepHeads = [
			{ at: 0, title: 'For the sauce' },
			{ at: 1, title: 'To Cook the Chicken' },
		];
		const text = stepsText(steps, stepHeads);
		expect(text).toBe('For the sauce:\nWhisk the sauce.\nTo Cook the Chicken:\nSear the chicken.\nGlaze it.');
		expect(parseSteps(text)).toEqual({ steps, stepHeads });
	});

	it('group the steps under their headings, numbered all the way through', () => {
		const steps = ['Gather everything.', 'Whisk the sauce.', 'Sear the chicken.'];
		const heads = [{ at: 1, title: 'For the sauce' }];
		expect(stepGroups(steps, heads)).toEqual([
			{ title: null, from: 0, steps: [{ step: 'Gather everything.', n: 0 }] },
			{
				title: 'For the sauce',
				from: 1,
				steps: [
					{ step: 'Whisk the sauce.', n: 1 },
					{ step: 'Sear the chicken.', n: 2 },
				],
			},
		]);
		expect(stepGroups(steps)).toHaveLength(1);
		const shared = recipeText({
			title: 'Teriyaki',
			servings: null,
			totalMinutes: null,
			activeMinutes: null,
			ingredients: [],
			steps,
			stepHeads: heads,
			notes: null,
			prepAhead: [],
			proteins: [],
			vegetables: [],
			types: [],
			meal: 'dinner',
			sourceUrl: null,
		});
		expect(shared).toContain('Steps\n1. Gather everything.\nFor the sauce:\n2. Whisk the sauce.\n3. Sear the chicken.');
	});

	it('keep a long line ending in ":" as a step, and drop a heading with no step after it', () => {
		const long = 'Make the dressing by whisking together everything in the list below, which you will need:';
		expect(parseSteps(`${long}\n\nServe it.\nLeftovers:`)).toEqual({ steps: [long, 'Serve it.'], stepHeads: [] });
	});
});
