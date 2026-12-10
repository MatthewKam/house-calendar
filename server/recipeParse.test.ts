import { describe, expect, it } from 'vitest';
import {
	fromRecipeData,
	tidyStepHeads,
	minutesOf,
	parseIngredient,
	parseIngredients,
	parseRecipeText,
	prepAheadOf,
	tagsOf,
} from '../shared/recipeParse.ts';

const one = (line: string) => parseIngredient(line);

describe('ingredient lines', () => {
	it('reads amounts as numbers: fractions, mixed, unicode, ranges and words', () => {
		expect(
			[
				'1 cup rice',
				'1/2 cup milk',
				'1 1/2 cups flour',
				'1½ tsp salt',
				'1 ½ tbsp sugar',
				'¾ cup oats',
				'1.5 lb beef',
			].map((l) => one(l)?.amount),
		).toEqual([1, 0.5, 1.5, 1.5, 1.5, 0.75, 1.5]);
		// A range is its first number; "1-1/2" (an old way to write it) is one and a half.
		expect(
			['2-3 cloves garlic', '2 to 3 carrots', '1-1/2 cups water', 'two eggs', 'one onion'].map((l) => one(l)?.amount),
		).toEqual([2, 2, 1.5, 2, 1]);
	});

	it('writes measures short, keeps counted ones as written, and finds the item', () => {
		expect(one('2 Tablespoons olive oil')).toEqual({ group: null, amount: 2, unit: 'tbsp', item: 'olive oil' });
		expect(one('1 T soy sauce')).toMatchObject({ unit: 'tbsp', item: 'soy sauce' });
		expect(one('1 t vanilla')).toMatchObject({ unit: 'tsp', item: 'vanilla' });
		expect(one('8 ounces cream cheese, softened')).toMatchObject({
			amount: 8,
			unit: 'oz',
			item: 'cream cheese, softened',
		});
		expect(one('2 cups of chicken broth')).toMatchObject({ unit: 'cups', item: 'chicken broth' });
		expect(one('3 cloves garlic, minced')).toMatchObject({ amount: 3, unit: 'cloves', item: 'garlic, minced' });
		expect(one('500g beef mince')).toMatchObject({ amount: 500, unit: 'g', item: 'beef mince' });
		expect(one('1 tbsp. honey')).toMatchObject({ unit: 'tbsp', item: 'honey' });
		expect(one('4 fl oz cream')).toMatchObject({ unit: 'fl oz', item: 'cream' });
		// A count has no measure: the size stays with the item.
		expect(one('2 large eggs')).toEqual({ group: null, amount: 2, unit: null, item: 'large eggs' });
	});

	it('moves a size in brackets after the item', () => {
		expect(one('2 (14 oz) cans diced tomatoes, drained')).toEqual({
			group: null,
			amount: 2,
			unit: 'cans',
			item: 'diced tomatoes, drained (14 oz)',
		});
	});

	it('takes "a can" as one, but leaves a pinch and no amount as written', () => {
		expect(one('a can of chickpeas')).toMatchObject({ amount: 1, unit: 'can', item: 'chickpeas' });
		expect(one('a pinch of salt')).toEqual({ group: null, amount: null, unit: null, item: 'a pinch of salt' });
		expect(one('Salt and pepper to taste')).toEqual({
			group: null,
			amount: null,
			unit: null,
			item: 'Salt and pepper to taste',
		});
		// Nothing after the measure: the line stays whole.
		expect(one('2 cups')).toEqual({ group: null, amount: null, unit: null, item: '2 cups' });
	});

	it('drops bullets and tick boxes', () => {
		expect(['- 1 onion', '• 1 onion', '▢ 1 onion', '[ ] 1 onion', '* 1 onion'].map((l) => one(l)?.item)).toEqual(
			Array(5).fill('onion'),
		);
	});

	it('reads typed lines with headings, and writes the same lines back the same way', () => {
		expect(parseIngredients('For the sauce:\n2 tbsp soy sauce\n\n1 tsp sugar')).toEqual([
			{ group: 'For the sauce', amount: 2, unit: 'tbsp', item: 'soy sauce' },
			{ group: 'For the sauce', amount: 1, unit: 'tsp', item: 'sugar' },
		]);
	});
});

describe('times', () => {
	it('reads written times and a page’s durations', () => {
		expect(
			[
				'45 minutes',
				'1 hour 30 minutes',
				'1 hr 30 min',
				'1h30',
				'1 ½ hours',
				'2 hrs',
				'PT1H30M',
				'PT45M',
				'P1DT2H',
				'soon',
			].map(minutesOf),
		).toEqual([45, 90, 90, 90, 90, 120, 90, 45, 1560, null]);
	});
});

describe('prep ahead', () => {
	it('finds what starts before the day, and how long ahead', () => {
		expect(
			prepAheadOf([
				'Mix the marinade. Marinate the chicken for at least 4 hours or overnight.',
				'Soak the beans overnight.',
				'Thaw the shrimp in the fridge.',
				'Let the dough rest for 10 minutes.',
				'Chill for 1 hour.',
			]),
		).toEqual([
			{ what: 'Marinate the chicken for at least 4 hours or overnight.', hoursBefore: 4 },
			{ what: 'Soak the beans overnight.', hoursBefore: 12 },
			{ what: 'Thaw the shrimp in the fridge.', hoursBefore: 24 },
		]);
	});
});

describe('tags', () => {
	const ing = (item: string, amount: number | null = 1) => ({ group: null, amount, unit: null, item });

	it('finds proteins and vegetables by name, not by broth or sauce', () => {
		const t = tagsOf({
			title: 'Beef and Broccoli Stir Fry',
			ingredients: [
				ing('flank steak'),
				ing('broccoli florets'),
				ing('chicken broth'),
				ing('fish sauce'),
				ing('green beans'),
				ing('cornstarch'),
				ing('egg', 1),
			],
			steps: ['Stir-fry the beef.'],
		});
		expect(t.proteins).toEqual(['beef']);
		expect(t.vegetables).toEqual(['broccoli', 'green beans']);
		expect(t.types).toEqual(['stir-fry']);
		expect(t.meal).toBe('dinner');
	});

	it('names the kind of dish, the cuisine and the meal', () => {
		expect(
			tagsOf({
				title: 'Kimchi Fried Rice',
				ingredients: [ing('cooked rice'), ing('kimchi'), ing('eggs', 2)],
				steps: [],
			}),
		).toMatchObject({
			types: ['rice', 'Korean'],
			meal: 'dinner',
		});
		expect(tagsOf({ title: 'Banana Pancakes', ingredients: [ing('eggs', 2)], steps: [] }).meal).toBe('breakfast');
		expect(tagsOf({ title: 'Chocolate Chip Cookies', ingredients: [ing('eggs', 2)], steps: [] })).toMatchObject({
			proteins: [],
			types: ['baking'],
			meal: 'dessert',
		});
		// A pot pie is dinner.
		expect(tagsOf({ title: 'Chicken Pot Pie', ingredients: [ing('chicken')], steps: [] }).meal).toBe('dinner');
		expect(
			tagsOf({ title: 'Spinach Frittata', ingredients: [ing('eggs', 8), ing('spinach')], steps: [] }).proteins,
		).toEqual(['eggs']);
	});
});

describe('a pasted recipe', () => {
	it('reads a note with headings, groups, times and numbered steps', () => {
		const note = `Grandma's Bulgogi

Serves 4 | Prep: 15 min | Cook: 10 min

Ingredients
For the marinade:
- 1/3 cup soy sauce
- 2 tbsp brown sugar
- 4 cloves garlic, minced
- 1 Asian pear, grated
For the beef:
- 1 1/2 lb ribeye, thinly sliced
- 2 green onions

Instructions
1. Mix the marinade in a bowl.
2. Add the beef and marinate overnight
in the fridge.
3. Cook in a hot pan until browned, 2 to 3 minutes a side.

Notes
Use pork shoulder for a spicy version.`;
		expect(parseRecipeText(note)).toEqual({
			title: "Grandma's Bulgogi",
			servings: 4,
			totalMinutes: 25,
			activeMinutes: 15,
			ingredients: [
				{ group: 'For the marinade', amount: 1 / 3, unit: 'cup', item: 'soy sauce' },
				{ group: 'For the marinade', amount: 2, unit: 'tbsp', item: 'brown sugar' },
				{ group: 'For the marinade', amount: 4, unit: 'cloves', item: 'garlic, minced' },
				{ group: 'For the marinade', amount: 1, unit: null, item: 'Asian pear, grated' },
				{ group: 'For the beef', amount: 1.5, unit: 'lb', item: 'ribeye, thinly sliced' },
				{ group: 'For the beef', amount: 2, unit: null, item: 'green onions' },
			],
			steps: [
				'Mix the marinade in a bowl.',
				'Add the beef and marinate overnight in the fridge.',
				'Cook in a hot pan until browned, 2 to 3 minutes a side.',
			],
			notes: 'Use pork shoulder for a spicy version.',
			prepAhead: [{ what: 'Add the beef and marinate overnight in the fridge.', hoursBefore: 12 }],
			proteins: ['beef'],
			vegetables: [],
			types: ['Korean'],
			meal: 'dinner',
			sourceUrl: null,
		});
	});

	it('reads a bare note without headings: amount lines, then sentences', () => {
		const note = `Sheet pan sausage and veggies
2 lb baby potatoes, halved
1 lb smoked sausage, sliced
2 cups broccoli florets
2 tbsp olive oil
Salt and pepper
Heat the oven to 425 and line a sheet pan.
Toss everything with the oil, salt and pepper.
Roast for 30 minutes, stirring once.`;
		const r = parseRecipeText(note)!;
		expect(r.title).toBe('Sheet pan sausage and veggies');
		expect(r.ingredients.map((i) => i.item)).toEqual([
			'baby potatoes, halved',
			'smoked sausage, sliced',
			'broccoli florets',
			'olive oil',
			'Salt and pepper',
		]);
		expect(r.steps).toHaveLength(3);
		expect(r).toMatchObject({ proteins: ['pork'], vegetables: ['broccoli', 'potatoes'], types: ['sheet pan'] });
	});

	it('takes Directions, Method and markdown headings, and "Step 1" lines', () => {
		const r = parseRecipeText(
			'# Rice\n\n**Ingredients:**\n1 cup rice\n2 cups water\n\n## Method\nStep 1\nRinse the rice.\nStep 2\nSimmer it covered for 18 minutes.',
		)!;
		expect(r.ingredients).toHaveLength(2);
		expect(r.steps).toEqual(['Rinse the rice.', 'Simmer it covered for 18 minutes.']);
		expect(r.title).toBe('Rice');
	});

	it('skips what a copied page adds after the recipe', () => {
		const r = parseRecipeText(
			'Easy Rice\nIngredients\n▢ 1 cup rice\n▢ 2 cups water\nInstructions\nSimmer for 18 minutes.\nNutrition\nCalories: 200kcal | Carbohydrates: 44g\nEquipment\nSaucepan',
		)!;
		expect(r.steps).toEqual(['Simmer for 18 minutes.']);
		expect(r.notes).toBeNull();
	});

	it('takes short section names over amount lines as headings, as recipe sites copy them', () => {
		const copied = `Chicken Chow Mein (鸡肉炒面)
By Maggie Zhu
4.89 from 18 votes
Prep Time: 15minutes minutes
Cook Time: 10minutes minutes
Total Time: 25minutes minutes
Servings: 4 servings
This chicken chow mein is my 25 minute weeknight version with springy noodles.
Ingredients
Marinating
6 oz boneless chicken breast or thighs , thinly sliced
1 tablespoon Shaoxing wine (or dry sherry)
Sauce
1/4 cup chicken broth
1 tablespoon soy sauce (*Footnote 1)
Stir fry
2 tablespoons peanut oil (or vegetable oil)
4 cups shredded cabbage (*Footnote 2)
Salt
2 small carrots , julienned (yields 1 cup) (*Footnote 2)
Instructions
Add the chicken along with the marinating ingredients into a medium-sized bowl.
Combine all the sauce ingredients in a small bowl and stir to mix well.
Notes
Add 1 teaspoon dark soy sauce for a dark brown color.`;
		const r = parseRecipeText(copied)!;
		expect(r).toMatchObject({
			title: 'Chicken Chow Mein (鸡肉炒面)',
			servings: 4,
			totalMinutes: 25,
			activeMinutes: 15,
		});
		expect(r.ingredients.map((i) => [i.group, i.amount, i.unit, i.item])).toEqual([
			['Marinating', 6, 'oz', 'boneless chicken breast or thighs, thinly sliced'],
			['Marinating', 1, 'tbsp', 'Shaoxing wine (or dry sherry)'],
			['Sauce', 0.25, 'cup', 'chicken broth'],
			['Sauce', 1, 'tbsp', 'soy sauce'],
			['Stir fry', 2, 'tbsp', 'peanut oil (or vegetable oil)'],
			['Stir fry', 4, 'cups', 'shredded cabbage'],
			// Salt over an amount line is still salt.
			['Stir fry', null, null, 'Salt'],
			['Stir fry', 2, null, 'small carrots, julienned (yields 1 cup)'],
		]);
		expect(r.steps).toHaveLength(2);
		expect(r.notes).toBe('Add 1 teaspoon dark soy sauce for a dark brown color.');
		expect(r).toMatchObject({
			proteins: ['chicken'],
			vegetables: ['carrots', 'cabbage'],
			types: ['noodles', 'Chinese'],
		});
	});

	it('puts headings over the steps they head, dropping the pictures a copied page leaves behind', () => {
		const copied = `Recipe - Chicken Teriyaki

\ufffc

Ingredients
* 1 tsp ginger (grated, with juice)
For the Teriyaki Sauce
* 2 Tbsp sake
* 4 Tbsp soy sauce
For the Chicken
* 2 lb boneless, skin-on chicken thighs
Instructions
* Gather all the ingredients.
* \ufffc
To Make the Teriyaki Marinade
* Grate the ginger and add it to a large bowl. Next, grate the onion into the bowl.
* \ufffc
* To the same bowl, add the teriyaki sauce ingredients. Mix together well.
* \ufffc
To Prepare the Chicken
* Prick both sides of the chicken thighs with a fork so it absorbs more flavor.
* \ufffc
To Cook the Teriyaki Chicken
* Heat a large frying pan over medium heat. When the pan is hot, add the oil.
* \ufffc
* Serve on a plate and drizzle the remaining pan sauce on top.
* \ufffc
To Store
* You can keep the leftovers in an airtight container for 3 days.`;
		const r = parseRecipeText(copied)!;
		expect(r.title).toBe('Chicken Teriyaki');
		expect(r.ingredients.map((i) => i.group)).toEqual([
			null,
			'For the Teriyaki Sauce',
			'For the Teriyaki Sauce',
			'For the Chicken',
		]);
		expect(r.steps).toEqual([
			'Gather all the ingredients.',
			'Grate the ginger and add it to a large bowl. Next, grate the onion into the bowl.',
			'To the same bowl, add the teriyaki sauce ingredients. Mix together well.',
			'Prick both sides of the chicken thighs with a fork so it absorbs more flavor.',
			'Heat a large frying pan over medium heat. When the pan is hot, add the oil.',
			'Serve on a plate and drizzle the remaining pan sauce on top.',
		]);
		expect(r.stepHeads).toEqual([
			{ at: 1, title: 'To Make the Teriyaki Marinade' },
			{ at: 3, title: 'To Prepare the Chicken' },
			{ at: 4, title: 'To Cook the Teriyaki Chicken' },
		]);
		expect(r.notes).toBe('You can keep the leftovers in an airtight container for 3 days.');
	});

	it('finds step headings among numbered steps, and leaves a plain recipe’s steps alone', () => {
		const numbered = parseRecipeText(`Fried rice
Ingredients
2 cups cooked rice
2 eggs
Method
For the eggs:
1. Beat the eggs with a pinch of salt.
2. Scramble them in a hot pan and set aside.
FOR THE RICE
3. Fry the rice in the same pan until it crackles.
Keep it moving.
4. Stir the eggs back in and serve.`)!;
		expect(numbered.steps).toEqual([
			'Beat the eggs with a pinch of salt.',
			'Scramble them in a hot pan and set aside.',
			'Fry the rice in the same pan until it crackles. Keep it moving.',
			'Stir the eggs back in and serve.',
		]);
		expect(numbered.stepHeads).toEqual([
			{ at: 0, title: 'For the eggs' },
			{ at: 2, title: 'FOR THE RICE' },
		]);
		// Unbulleted, unnumbered steps: a short plain line is a step, not a heading.
		const plain = parseRecipeText(`Toast
Ingredients
2 slices bread
1 tbsp butter
Instructions
Toast the bread until it is golden on both sides.
Serve hot
Spread the butter on while the toast is still warm.`)!;
		expect(plain.steps).toHaveLength(3);
		expect(plain.stepHeads).toBeUndefined();
	});

	it('gives up when there are no ingredients or no steps to find', () => {
		expect(parseRecipeText('Dinner idea: tacos on Tuesday')).toBeNull();
		expect(parseRecipeText('Ingredients\n1 cup rice\n2 cups water')).toBeNull();
	});
});

describe("a page's recipe data", () => {
	it('reads sections of steps, page codes, the category and the cuisine', () => {
		const r = fromRecipeData(
			{
				'@type': 'Recipe',
				name: 'Mom&#39;s Pancakes',
				recipeYield: '12 pancakes',
				cookTime: 'PT20M',
				recipeCategory: ['Breakfast'],
				recipeCuisine: 'American, Comfort food',
				recipeIngredient: ['1 &frac12; cups flour', '<b>2</b> eggs', '1 cup milk'],
				recipeInstructions: [
					{
						'@type': 'HowToSection',
						name: 'Batter',
						itemListElement: [{ '@type': 'HowToStep', text: 'Whisk it all &amp; rest 5 minutes.' }],
					},
					{
						'@type': 'HowToSection',
						name: 'Cook',
						itemListElement: [{ '@type': 'HowToStep', text: 'Fry in butter.' }],
					},
				],
			},
			'https://food.example/pancakes',
		)!;
		expect(r).toMatchObject({
			title: "Mom's Pancakes",
			servings: 12,
			totalMinutes: 20,
			activeMinutes: null,
			steps: ['Whisk it all & rest 5 minutes.', 'Fry in butter.'],
			// Each section's name heads its steps.
			stepHeads: [
				{ at: 0, title: 'Batter' },
				{ at: 1, title: 'Cook' },
			],
			types: ['American'],
			meal: 'breakfast',
			sourceUrl: 'https://food.example/pancakes',
		});
		expect(r.ingredients.map((i) => [i.amount, i.unit, i.item])).toEqual([
			[1.5, 'cups', 'flour'],
			[2, null, 'eggs'],
			[1, 'cup', 'milk'],
		]);
	});

	it("tidies a recipe plugin's notes and second measures", () => {
		const r = fromRecipeData({
			recipeIngredient: [
				'4 chicken drumsticks ((Note 1))',
				'400 g / 14oz white mushrooms (, sliced)',
				'30 g / 2 tbsp unsalted butter',
			],
			recipeInstructions: 'Cook.',
		})!;
		expect(r.ingredients.map((i) => i.item)).toEqual([
			'chicken drumsticks',
			'white mushrooms (sliced)',
			'unsalted butter',
		]);
	});

	it('takes steps given as one block of words, and gives up without ingredients or steps', () => {
		const data = { name: 'Rice', recipeIngredient: ['1 cup rice'], recipeInstructions: '1. Rinse.<br>2. Simmer.' };
		expect(fromRecipeData(data)!.steps).toEqual(['Rinse.', 'Simmer.']);
		expect(fromRecipeData({ ...data, recipeInstructions: [] })).toBeNull();
		expect(fromRecipeData({ name: 'Rice', recipeInstructions: 'Simmer.' })).toBeNull();
	});
});

describe('step headings a reader gives back', () => {
	it('keeps only ones over steps that are there, one to a step, in order', () => {
		const steps = ['Whisk.', 'Sear.', 'Glaze.'];
		expect(
			tidyStepHeads(steps, [
				{ at: 2, title: 'Finish' },
				{ at: 0, title: 'Sauce' },
				{ at: 0, title: 'Again' },
				{ at: 5, title: 'Nowhere' },
				{ at: 1, title: ' ' },
			]),
		).toEqual([
			{ at: 0, title: 'Sauce' },
			{ at: 2, title: 'Finish' },
		]);
	});
});
