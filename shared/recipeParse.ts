import type { Ingredient, Meal, PrepAhead, RecipeFields, StepHead } from './recipes.ts';

// Recipes read by code, without asking Claude (docs/recipes.md): ingredient lines ("1 ½ cups flour"), a whole
// recipe pasted as words (a note), and what's found in them: servings, times, prep ahead, proteins, vegetables,
// types and the meal. The edit form reads typed ingredient lines with it; the server reads pasted words and a
// page's recipe data with it, and asks Claude only when code can't find the recipe (or for pictures).

// ---- Amounts and units -------------------------------------------------------

const FRACTION: Record<string, number> = {
	'⅛': 1 / 8,
	'⅙': 1 / 6,
	'⅕': 1 / 5,
	'¼': 1 / 4,
	'⅓': 1 / 3,
	'⅜': 3 / 8,
	'⅖': 2 / 5,
	'½': 1 / 2,
	'⅗': 3 / 5,
	'⅝': 5 / 8,
	'⅔': 2 / 3,
	'¾': 3 / 4,
	'⅘': 4 / 5,
	'⅚': 5 / 6,
	'⅞': 7 / 8,
};
const F = Object.keys(FRACTION).join('');
/** One amount: "1", "1.5", "1/2", "1 1/2", "½", "1½", "1 ½". */
const ONE = `(?:\\d+\\s+\\d+\\s*/\\s*\\d+|\\d+\\s*/\\s*\\d+|\\d+(?:\\.\\d+)?\\s*[${F}]|\\d+(?:\\.\\d+)?|\\.\\d+|[${F}])`;
/** An amount at the start of a line, or a range ("2-3", "2 to 3", "1-1/2"). */
const AMOUNT = new RegExp(`^(${ONE})(?:\\s*(?:-|–|—|to|or)\\s*(${ONE}))?(?![\\d/.])`, 'i');

const NUMBER_WORDS: Record<string, number> = {
	one: 1,
	two: 2,
	three: 3,
	four: 4,
	five: 5,
	six: 6,
	seven: 7,
	eight: 8,
	nine: 9,
	ten: 10,
	eleven: 11,
	twelve: 12,
	dozen: 12,
	half: 0.5,
};

/** An amount's value: "1 1/2" is 1.5. */
function valueOf(s: string): number {
	const t = s.trim();
	let m = /^(\d+)\s+(\d+)\s*\/\s*(\d+)$/.exec(t);
	if (m) return Number(m[1]) + (Number(m[3]) ? Number(m[2]) / Number(m[3]) : 0);
	m = /^(\d+)\s*\/\s*(\d+)$/.exec(t);
	if (m) return Number(m[2]) ? Number(m[1]) / Number(m[2]) : 0;
	m = new RegExp(`^(\\d+(?:\\.\\d+)?)?\\s*([${F}])$`).exec(t);
	if (m) return (m[1] ? Number(m[1]) : 0) + FRACTION[m[2]];
	return Number(t);
}

/** Measures written short, as a recipe card has them ("tablespoons" is tbsp). */
const SHORT: Record<string, string> = {
	tablespoon: 'tbsp',
	tablespoons: 'tbsp',
	tbsp: 'tbsp',
	tbsps: 'tbsp',
	tbs: 'tbsp',
	tbl: 'tbsp',
	tbls: 'tbsp',
	teaspoon: 'tsp',
	teaspoons: 'tsp',
	tsp: 'tsp',
	tsps: 'tsp',
	ounce: 'oz',
	ounces: 'oz',
	oz: 'oz',
	pound: 'lb',
	pounds: 'lb',
	lb: 'lb',
	lbs: 'lb',
	gram: 'g',
	grams: 'g',
	g: 'g',
	gr: 'g',
	kilogram: 'kg',
	kilograms: 'kg',
	kg: 'kg',
	kgs: 'kg',
	milliliter: 'ml',
	milliliters: 'ml',
	millilitre: 'ml',
	millilitres: 'ml',
	ml: 'ml',
	liter: 'l',
	liters: 'l',
	litre: 'l',
	litres: 'l',
	l: 'l',
	c: 'cup',
	qt: 'quart',
	qts: 'quarts',
	pt: 'pint',
	pts: 'pints',
	pkg: 'package',
	pkgs: 'packages',
};
/** Measures kept as written (lower case): "3 cloves garlic", "1 can chickpeas". */
const AS_WRITTEN = new Set(
	(
		'cup cups clove cloves can cans tin tins jar jars pinch pinches dash dashes splash slice slices stick sticks ' +
		'bunch bunches head heads package packages packet packets stalk stalks sprig sprigs handful handfuls ' +
		'quart quarts pint pints piece pieces bag bags box boxes block blocks sheet sheets drop drops bottle bottles ' +
		'envelope envelopes ear ears strip strips scoop scoops knob cube cubes loaf loaves fillet fillets'
	).split(' '),
);

/** The measure starting `words`, short, and how much of `words` it took; null when there's none. */
function unitOf(words: string): [string, number] | null {
	const fl = /^(fl\.?\s*oz\.?|fluid\s+ounces?)(?=\s|$)/i.exec(words);
	if (fl) return ['fl oz', fl[0].length];
	const m = /^([A-Za-z]+)\.?(?=[\s,]|$)/.exec(words);
	if (!m) return null;
	// T is a tablespoon and t a teaspoon (old cookbooks).
	if (m[1] === 'T') return ['tbsp', m[0].length];
	if (m[1] === 't') return ['tsp', m[0].length];
	const w = m[1].toLowerCase();
	if (SHORT[w]) return [SHORT[w], m[0].length];
	if (AS_WRITTEN.has(w)) return [w, m[0].length];
	return null;
}

/** Measures that, in a step, say how to cut rather than how much ("cut into 4 pieces"): not scaled. */
const CUT_INTO = new Set('piece pieces strip strips cube cubes sheet sheets'.split(' '));

/** A word as its one form ("eggs" and "egg", "tomatoes" and "tomato"), to find an ingredient named in a step. */
const oneOf = (w: string) => w.toLowerCase().replace(/(?:es|s)$/, '');

/**
 * A step's amounts scaled with the recipe (×2: "Whisk 2 cups flour" reads "Whisk 4 cups flour"): an amount
 * followed by a measure ("1 ½ tbsp", "2-3 cloves") or by one of the recipe's ingredients ("3 eggs"). Times,
 * heat, pan sizes and cuts ("10 minutes", "350°F", "9x13", "1-inch", "4 pieces") stay as written.
 */
export function scaleStep(step: string, scale: number, items: string[], format: (n: number) => string): string {
	if (scale === 1) return step;
	const named = new Set(
		items.flatMap((i) =>
			i
				.split(/[^A-Za-z]+/)
				.filter((w) => w.length > 2)
				.map(oneOf),
		),
	);
	const found = new RegExp(
		`(?<![\\w.°/×-])(${ONE})(?:(\\s*(?:-|–|—|to|or)\\s*)(${ONE}))?(?![\\d/.°]|\\s*(?:x|×|-|%))`,
		'gi',
	);
	return step.replace(
		found,
		(all: string, a: string, between: string | undefined, b: string | undefined, at: number) => {
			const after = step.slice(at + all.length).replace(/^\s+/, '');
			const unit = /^(?:of\s)/i.test(after) ? null : unitOf(after);
			const word = /^[A-Za-z]+/.exec(after)?.[0];
			const measured = unit && !CUT_INTO.has(after.slice(0, unit[1]).replace(/\.$/, '').toLowerCase());
			if (!measured && !(word && !unit && named.has(oneOf(word)))) return all;
			const first = format(valueOf(a) * scale);
			return b === undefined ? first : `${first}${between}${format(valueOf(b) * scale)}`;
		},
	);
}

/** Bullets and tick boxes a list line can start with. */
const BULLET = /^(?:[-–—•*·▪▫◦‣○●▢☐□✓✔]|\[\s?[xX]?\s?\])\s*/;

/**
 * One ingredient line: "1 ½ cups flour", "2 (14 oz) cans tomatoes, drained", "a pinch of salt", "Salt to taste".
 * The amount is a number to scale (the first of a range); null when there's none. Null for an empty line.
 */
export function parseIngredient(raw: string, group: string | null = null): Ingredient | null {
	const line = raw
		.replace(BULLET, '')
		// A page's own footnotes ("(*Footnote 1)", "(Note 2)") mean nothing off the page.
		.replace(/\s*\(\s*\*?\s*(?:see )?(?:foot)?notes?\s*\d*\s*\)/gi, '')
		.replace(/\s+/g, ' ')
		.replace(/ ,/g, ',')
		.trim();
	if (!line) return null;
	let rest = line;
	let amount: number | null = null;
	const m = AMOUNT.exec(rest);
	if (m) {
		const first = valueOf(m[1]);
		const second = m[2] ? valueOf(m[2]) : null;
		// "1-1/2" is one and a half; "2-3" is two (the first of the range).
		amount = second !== null && second < 1 && first >= 1 && Number.isInteger(first) ? first + second : first;
		rest = rest.slice(m[0].length).trim();
	} else {
		const word = /^([A-Za-z]+)\b\s*/.exec(rest);
		const w = word?.[1].toLowerCase();
		if (w && w in NUMBER_WORDS && w !== 'half' && w !== 'dozen') {
			amount = NUMBER_WORDS[w];
			rest = rest.slice(word![0].length);
		} else if (w === 'a' || w === 'an') {
			// "a can of beans" is 1 can; "a few sprigs" and "a pinch of salt" stay as written.
			const after = rest.slice(word![0].length);
			const unit = unitOf(after);
			if (unit && !/^(pinch|dash|splash)/i.test(after)) {
				amount = 1;
				rest = after;
			}
		}
	}
	// A size in brackets before the measure ("2 (14 oz) cans") goes after the item.
	let size = '';
	if (amount !== null) {
		const paren = /^\(([^)]{1,40})\)\s*/.exec(rest);
		if (paren) {
			size = ` (${paren[1].trim()})`;
			rest = rest.slice(paren[0].length);
		}
	}
	const unit = amount !== null ? unitOf(rest) : null;
	if (unit) rest = rest.slice(unit[1]).trim();
	// The same in another measure ("30 g / 2 tbsp butter"): the first is enough.
	if (unit) rest = rest.replace(new RegExp(`^/\\s*${ONE}\\s*(?:[A-Za-z]+\\.?)?\\s+`), '');
	rest = rest
		.replace(/^of\s+/i, '')
		.replace(/^[,.]\s*/, '')
		.trim();
	const item = (rest + size).trim();
	// Nothing left after the amount ("2 cups"): keep the line whole.
	if (!item) return { group, amount: null, unit: null, item: line.slice(0, 200) };
	return { group, amount: amount || null, unit: unit?.[0] ?? null, item: item.slice(0, 200) };
}

/**
 * Ingredient lines as typed (one a line) back into amounts. A line ending in ":" ("For the marinade:")
 * is a heading for the lines after it.
 */
export function parseIngredients(text: string): Ingredient[] {
	let group: string | null = null;
	const out: Ingredient[] = [];
	for (const raw of text.split('\n')) {
		const line = raw.trim();
		if (!line) continue;
		if (line.endsWith(':')) {
			group = line.slice(0, -1).trim().slice(0, 80) || null;
			continue;
		}
		const one = parseIngredient(line, group);
		if (one) out.push(one);
	}
	return out;
}

// ---- Times and servings -------------------------------------------------------

/** "1 hour 30 minutes", "1 hr 30 min", "1h30", "45 mins", "1 ½ hours", or "PT1H30M" (a page's recipe data): minutes, or null. */
export function minutesOf(text: string): number | null {
	const t = text.trim();
	const iso = /^P(?:(\d+)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:\d+(?:\.\d+)?S)?)?$/i.exec(t);
	if (iso && t.length > 1) {
		const m = Number(iso[1] ?? 0) * 1440 + Number(iso[2] ?? 0) * 60 + Number(iso[3] ?? 0);
		return Math.round(m) || null;
	}
	const hours = new RegExp(`(${ONE})\\s*(?:h|hrs?|hours?)\\b`, 'i').exec(t);
	const mins = /(\d+)\s*(?:m|mins?|minutes?)\b/i.exec(t);
	const shortHm = /\b(\d+)\s*h\s*(\d+)\b/i.exec(t);
	if (shortHm && !mins) return Number(shortHm[1]) * 60 + Number(shortHm[2]);
	if (!hours && !mins) return null;
	const total = (hours ? valueOf(hours[1]) * 60 : 0) + (mins ? Number(mins[1]) : 0);
	return Math.round(total) || null;
}

type Meta = { servings?: number; prep?: number; cook?: number; total?: number; active?: number };

/** A line's servings and times ("Serves 4", "Prep: 10 min | Cook: 20 min"), or null when it says something else. */
function metaOf(line: string): Meta | null {
	const parts = line
		.replace(/[*_#]/g, '')
		.split(/\s*[|•·]\s*|\s{2,}|\t/)
		.map((p) => p.trim())
		.filter(Boolean);
	if (!parts.length) return null;
	const meta: Meta = {};
	for (const p of parts) {
		const serves = /^(?:serves|servings?|serving size|yields?|makes|portions?)\s*:?\s*(?:about\s+)?(\d+)/i.exec(p);
		if (serves) {
			meta.servings = Number(serves[1]);
			continue;
		}
		const time =
			/^(prep(?:aration)?|cook(?:ing)?|bake|baking|total|active|hands[- ]on|ready in)(\s+time)?\s*(:|–|-)?\s*(.+)$/i.exec(
				p,
			);
		const minutes = time && (time[2] || time[3] || /ready in/i.test(time[1])) ? minutesOf(time[4]) : null;
		if (!time || minutes === null) return null;
		const kind = time[1].toLowerCase();
		if (kind.startsWith('prep')) meta.prep = minutes;
		else if (kind.startsWith('cook') || kind.startsWith('bak')) meta.cook = minutes;
		else if (kind === 'total' || kind === 'ready in') meta.total = minutes;
		else meta.active = minutes;
	}
	return meta;
}

// ---- What's found in a recipe -------------------------------------------------

/** For matching: lower case, without accents (jalapeño is jalapeno). */
const plain = (words: string) => words.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Words that name something else ("chicken broth" isn't chicken, "cornstarch" isn't corn). */
const NOT_THE_THING =
	/\b(?:chicken|beef|vegetable|bone|fish|pork)\s+(?:broth|stock|bouillon|base|fat)\b|\b(?:fish|oyster|black bean) sauce\b|\bbean paste\b|\begg (?:wash|noodles?)\b|\bred pepper flakes\b|\b(?:vanilla|coffee|jelly) beans?\b/g;
/** Vegetables named with a protein's word: not beans. */
const NOT_A_PROTEIN = /\b(?:green|string) beans?\b|\bbean sprouts\b/g;

const PROTEINS: [string, RegExp][] = [
	['chicken', /\bchicken\b/],
	['beef', /\b(?:beef|steak|brisket|sirloin|ribeye|chuck|flank)\b/],
	['pork', /\b(?:pork|bacon|ham|sausages?|chorizo|prosciutto|pancetta)\b/],
	['lamb', /\blamb\b/],
	['turkey', /\bturkey\b/],
	['fish', /\b(?:fish|salmon|cod|tilapia|tuna|halibut|trout|mahi|snapper|sea bass|haddock|sardines?)\b/],
	['shrimp', /\b(?:shrimp|prawns?)\b/],
	['tofu', /\b(?:tofu|tempeh)\b/],
	['beans', /\b(?:beans?|chickpeas?|garbanzos?|lentils?)\b/],
];

const VEGETABLES: [string, RegExp][] = [
	['broccoli', /\bbroccoli(?:ni)?\b/],
	['carrots', /\bcarrots?\b/],
	['sweet potatoes', /\bsweet potato(?:es)?\b/],
	['potatoes', /(?<!sweet )\bpotato(?:es)?\b/],
	['spinach', /\bspinach\b/],
	['kale', /\bkale\b/],
	['cabbage', /\bcabbage\b/],
	['bell peppers', /\b(?:bell|red|green|yellow|orange) peppers?\b/],
	['zucchini', /\b(?:zucchini|courgettes?)\b/],
	['mushrooms', /\bmushrooms?\b/],
	['tomatoes', /\b(?:tomato(?:es)?|cherry tomatoes)\b(?! paste| sauce| puree)/],
	['cauliflower', /\bcauliflower\b/],
	['green beans', /\b(?:green|string) beans?\b/],
	['peas', /\b(?:snap |snow )?peas\b/],
	['corn', /\bcorn\b(?!starch| starch|meal| syrup| tortilla| flour)/],
	['celery', /\bcelery\b/],
	['cucumber', /\bcucumbers?\b/],
	['eggplant', /\b(?:eggplants?|aubergines?)\b/],
	['asparagus', /\basparagus\b/],
	['brussels sprouts', /\bbrussels? sprouts\b/],
	['squash', /\bsquash\b/],
	['pumpkin', /\bpumpkin\b/],
	['lettuce', /\b(?:lettuce|romaine)\b/],
	['bok choy', /\b(?:bok|pak) choy\b/],
	['leeks', /\bleeks?\b/],
	['beets', /\bbeets?\b/],
	['bean sprouts', /\bbean sprouts\b/],
	['okra', /\bokra\b/],
	['edamame', /\bedamame\b/],
];

/** Kinds of dish, found in the title (and some in the method). */
const KINDS: [string, RegExp, 'title' | 'all'][] = [
	['soup', /\bsoup\b/, 'title'],
	['stew', /\b(?:stew|chili)\b/, 'title'],
	[
		'pasta',
		/\b(?:pasta|spaghetti|penne|linguine|fettuccine|rigatoni|macaroni|mac and cheese|lasagna|ziti|orzo|gnocchi|carbonara|bolognese|tortellini|ravioli)\b/,
		'title',
	],
	['rice', /\b(?:rice|risotto|pilaf|paella|biryani|bibimbap)\b/, 'title'],
	['noodles', /\b(?:noodles?|ramen|udon|soba|lo mein|chow mein|pad thai|pho|japchae)\b/, 'title'],
	['salad', /\bsalad\b/, 'title'],
	['sandwich', /\b(?:sandwich(?:es)?|burgers?|wraps?|panini|sloppy joes?|banh mi)\b/, 'title'],
	['tacos', /\btacos?\b/, 'title'],
	['curry', /\bcurry\b/, 'all'],
	['stir-fry', /\bstir[- ]?fr(?:y|ied)\b/, 'all'],
	['sheet pan', /\bsheet[- ]pan\b/, 'all'],
	['slow cooker', /\b(?:slow cooker|crock[- ]?pot)\b/, 'all'],
	['grill', /\bgrill(?:ed|ing)?\b/, 'title'],
	[
		'baking',
		/\b(?:cakes?|cookies?|muffins?|bread|brownies?|scones?|biscuits?|cupcakes?|loaf|rolls|focaccia|pastry)\b/,
		'title',
	],
];

/** Cuisines, from the title and the ingredients. */
const CUISINES: [string, RegExp][] = [
	['Korean', /\b(?:korean|kimchi|gochujang|gochugaru|bulgogi|bibimbap|japchae|galbi)\b/],
	['Japanese', /\b(?:japanese|teriyaki|miso|katsu|ramen|udon|soba|dashi|sushi|yakitori)\b/],
	['Chinese', /\b(?:chinese|kung pao|lo mein|chow mein|hoisin|shaoxing|szechuan|sichuan|mapo)\b/],
	['Thai', /\b(?:thai|lemongrass|galangal|kaffir|(?:green|red|yellow) curry paste)\b/],
	['Vietnamese', /\b(?:vietnamese|pho|banh mi|nuoc cham)\b/],
	['Indian', /\b(?:indian|garam masala|tikka|masala|tandoori|dal|daal|dhal|paneer|biryani|korma|vindaloo|naan)\b/],
	[
		'Mexican',
		/\b(?:mexican|tacos?|enchiladas?|quesadillas?|fajitas?|burritos?|chipotle|cotija|carnitas|pozole|tamales?)\b/,
	],
	[
		'Italian',
		/\b(?:italian|risotto|lasagna|bolognese|carbonara|marinara|pesto|gnocchi|parmigiana|piccata|marsala|caprese|focaccia|minestrone|cacciatore)\b/,
	],
	['Mediterranean', /\b(?:mediterranean|greek|tzatziki|kalamata|souvlaki)\b/],
	['Middle Eastern', /\b(?:middle eastern|shawarma|za'?atar|sumac|tahini|hummus|falafel|harissa|kofta|tabbouleh)\b/],
	['American', /\b(?:american|bbq|barbecue|meatloaf|sloppy joes?|pot roast|buffalo|cornbread|mac and cheese)\b/],
	[
		'French',
		/\b(?:french(?! toast| fries| bread)|coq au vin|ratatouille|bourguignon|gratin|quiche|crepes?|nicoise|provencal)\b/,
	],
];

const MEALS: [Meal, RegExp][] = [
	[
		'breakfast',
		/\b(?:breakfast|pancakes?|waffles?|oatmeal|overnight oats|granola|french toast|omelet(?:te)?s?|frittata|muffins?|scones?|smoothie|hash browns?|porridge|shakshuka)\b/,
	],
	[
		'dessert',
		/\b(?:dessert|cakes?|cookies?|brownies?|blondies?|pudding|ice cream|cupcakes?|cheesecake|crumble|cobbler|fudge|mousse|truffles?|(?<!shepherd'?s |pot |cottage |meat |chicken )pie|tart)\b/,
	],
	['snack', /\b(?:snacks?|energy (?:bites|balls)|trail mix|popcorn|dip|hummus)\b/],
	['side', /\b(?:side|slaw|coleslaw|mashed potatoes|garlic bread|roasted vegetables)\b/],
	['lunch', /\blunch\b/],
];

const found = (list: [string, RegExp][], text: string, most: number) =>
	list
		.filter(([, re]) => re.test(text))
		.map(([name]) => name)
		.slice(0, most);

/** Things to start before the day: marinate overnight, soak the beans, thaw, let the dough rise for hours. */
export function prepAheadOf(steps: string[]): PrepAhead[] {
	const out: PrepAhead[] = [];
	for (const step of steps)
		for (const sentence of step.split(/(?<=[.!?;])\s+/)) {
			const s = plain(sentence);
			if (!/\b(?:marinat|soak|thaw|defrost|brine|rise|proof|chill|refrigerat|fridge)/.test(s)) continue;
			const atLeast = /\b(?:at least|for)\s+(\d+(?:\.\d+)?)\s*(?:-|to)?\s*\d*\s*(?:hours?|hrs?)\b/.exec(s);
			const hours =
				atLeast && Number(atLeast[1]) >= 2
					? Number(atLeast[1])
					: /\b(?:night before|day before|day ahead|a day in advance|24 hours)\b/.test(s)
						? 24
						: /\bovernight\b/.test(s)
							? 12
							: /\b(?:thaw|defrost)/.test(s)
								? 24
								: null;
			if (hours === null) continue;
			const what = sentence.replace(/\s+/g, ' ').trim();
			if (out.some((p) => p.what === what)) continue;
			out.push({ what: what.length > 200 ? `${what.slice(0, 199)}…` : what, hoursBefore: Math.min(hours, 240) });
			if (out.length === 10) return out;
		}
	return out;
}

/** Proteins, vegetables, types and the meal, from a recipe's words (what Claude is asked to fill in, by word lists). */
export function tagsOf(r: Pick<RecipeFields, 'title' | 'ingredients' | 'steps'>) {
	const title = plain(r.title);
	const items = r.ingredients.map((i) => plain(i.item).replace(NOT_THE_THING, ' ')).join('\n');
	const proteinWords = items.replace(NOT_A_PROTEIN, ' ');
	const method = plain(r.steps.join('\n'));
	const meal = MEALS.find(([, re]) => re.test(title))?.[0] ?? 'dinner';
	const proteins = found(PROTEINS, `${title}\n${proteinWords}`, 6);
	// Eggs only when they're the dish, not what holds a cake together.
	const eggs = r.ingredients.find(
		(i) => /\beggs?\b/.test(plain(i.item)) && !/\begg (?:wash|noodles?)\b/.test(plain(i.item)),
	);
	if (
		eggs &&
		proteins.length < 6 &&
		meal !== 'dessert' &&
		(/\b(?:eggs?|frittata|omelet(?:te)?|quiche|shakshuka)\b/.test(title) || (eggs.amount ?? 0) >= 3)
	)
		proteins.push('eggs');
	const kinds = KINDS.filter(([, re, where]) =>
		re.test(where === 'title' ? title : `${title}\n${items}\n${method}`),
	).map(([name]) => name);
	const cuisines = found(CUISINES, `${title}\n${items}`, 3);
	return {
		proteins,
		vegetables: found(VEGETABLES, items, 10),
		types: [...kinds, ...cuisines].slice(0, 8),
		meal,
	};
}

// ---- A pasted recipe ----------------------------------------------------------

const HEADING = /^[#*_\s]*(.*?)[*_\s:]*$/;
const INGREDIENTS_HEAD = /^(?:ingredients?|what you(?:'|’)?ll need|you(?:'|’)?ll need|you will need|shopping list)\b/i;
const STEPS_HEAD = /^(?:instructions?|directions?|method|steps|preparation|how to make(?: it)?|to make)\b/i;
const NOTES_HEAD = /^(?:notes?|tips?|cook(?:'|’)?s notes?|storage|to store|make ahead|variations?)\b/i;
/** Sections a copied web page has that aren't the recipe: skipped. */
const SKIP_HEAD =
	/^(?:nutrition(?: facts| information| info)?|equipment|video|did you make|rate this|reviews?|comments?|keywords?)\b/i;
/** Just the word for the steps section, nothing after it ("Instructions", not "To make the sauce"). */
const BARE_STEPS_HEAD = /^(?:instructions?|directions?|method|steps|preparation|how to make(?: it)?|to make(?: it)?)$/i;
/** A heading line: short, and only the heading's words (perhaps with a colon or a count). */
const isHead = (line: string, re: RegExp) => {
	const words = HEADING.exec(line)?.[1] ?? line;
	return re.test(words) && words.length <= 40 && !/[.!?]$/.test(words);
};
/** "1.", "2)", "Step 3:" at a line's start. */
const NUMBERED = /^(?:step\s*\d+\s*[:.)\-–]?|\d+\s*[.)]|\d+\s*[:\-–](?!\d))\s*/i;
/** A line that reads as a step, not an ingredient: numbered, or a sentence. */
const looksLikeStep = (line: string) => {
	if (NUMBERED.test(line) && !AMOUNT.test(line.replace(NUMBERED, ''))) return true;
	if (AMOUNT.test(line.replace(BULLET, ''))) return false;
	const words = line.split(/\s+/).length;
	return (words >= 6 && /[.!]$/.test(line)) || words >= 14;
};
/** Step headings as given back by a reader: only over steps that are there, one to a step, in order. */
export function tidyStepHeads(steps: string[], heads: StepHead[]): StepHead[] {
	return heads
		.filter((h, i) => h.at < steps.length && h.title.trim() && heads.findIndex((x) => x.at === h.at) === i)
		.sort((a, b) => a.at - b.at);
}

/** Bulleted ("* Stir", "- Stir"), but not markdown's bold ("**Sauce**"). */
const bulleted = (line: string) => BULLET.test(line) && !/^\*\*/.test(line);
/** Title Case: its longer words (two at least) all capitalised ("To Prepare the Chicken"; not "Serve hot"). */
const titleCase = (words: string) => {
	const long = words.split(/\s+/).filter((w) => w.length > 3);
	return long.length >= 2 && long.every((w) => /^[A-Z]/.test(w));
};
/**
 * A heading over some of the steps ("To Prepare the Chicken", "For the sauce:", "SAUCE"), with the step it's
 * over next: short, no full stop, and set out as a heading (a colon, capitals, Title Case, To… or For…),
 * or plain among bulleted or numbered steps.
 */
const stepHead = (line: string, next: string, numbered: boolean) => {
	if (!next || NUMBERED.test(line) || bulleted(line)) return null;
	const words = (HEADING.exec(line)?.[1] ?? line).trim();
	const count = words.split(/\s+/).length;
	if (!words || words.length > 60 || count > 8 || /[.!?,;]$/.test(words)) return null;
	const marked = NUMBERED.test(next) || bulleted(next);
	if (!marked && next.split(/\s+/).length < 4) return null;
	const titled =
		/:\s*$/.test(line) ||
		/^(?:to|for)\s/i.test(words) ||
		(/[A-Z]/.test(words) && words === words.toUpperCase()) ||
		titleCase(words);
	return titled || (marked && !numbered && count <= 5) ? words : null;
};

/** A heading over some of the ingredients: "For the sauce:", "SAUCE", "Marinade:". */
/** What a recipe lists without an amount: an ingredient, never a heading ("Salt", "Olive oil", "Cilantro, to serve"). */
const NO_AMOUNT_ITEM =
	/\b(?:salt|pepper|oil|water|ice|spray|butter|cilantro|parsley|basil|mint|herbs?|lemon|lime|garnish|taste|serv(?:e|ing)|optional|sesame seeds|scallions?|green onions?)\b/i;
const groupHead = (line: string, next = '') => {
	const words = (HEADING.exec(line)?.[1] ?? line).trim();
	if (!words || words.length > 60 || AMOUNT.test(words)) return null;
	if (
		line.trim().endsWith(':') ||
		/^for (?:the )?\w/i.test(words) ||
		(/[A-Z]/.test(words) && words === words.toUpperCase())
	)
		return words.split(/\s+/).length <= 6 ? words : null;
	// A short name over amount lines ("Sauce", "Stir fry", then "2 tbsp soy sauce"), as recipe sites copy them.
	if (
		words.split(/\s+/).length <= 3 &&
		!/[,()]/.test(words) &&
		!NO_AMOUNT_ITEM.test(words) &&
		AMOUNT.test(next.replace(BULLET, ''))
	)
		return words;
	return null;
};

/**
 * A recipe pasted as words (from a note or a message), read by its headings: a title, servings and times,
 * Ingredients, Instructions (or Method, Directions…) and Notes. Without headings, the run of amount lines are the
 * ingredients and what follows them the steps. Null when there aren't both ingredients and steps to find
 * (Claude can be asked to read it then).
 */
export function parseRecipeText(text: string): RecipeFields | null {
	const lines = text
		.replace(/\r\n?|\u2028/g, '\n')
		.split('\n')
		// A copied page's pictures come as "￼" (alone, or after a bullet): nothing to keep.
		.map((l) =>
			l
				.replace(/\u00a0/g, ' ')
				.replace(/\ufffc/g, '')
				.trim(),
		)
		.map((l) => (l.replace(BULLET, '').trim() ? l : ''));
	const hasIngredientsHead = lines.some((l) => isHead(l, INGREDIENTS_HEAD));
	let mode: 'head' | 'ingredients' | 'steps' | 'notes' | 'skip' = 'head';
	let title = '';
	let group: string | null = null;
	const meta: Meta = {};
	const ingredients: Ingredient[] = [];
	const steps: string[] = [];
	const stepHeads: StepHead[] = [];
	// A heading over the steps, waiting for the step it goes before.
	let stepHeadNext: string | null = null;
	const notes: string[] = [];
	let numbered = false;
	for (let n = 0; n < lines.length; n++) {
		const line = lines[n];
		if (!line) continue;
		if (isHead(line, INGREDIENTS_HEAD)) {
			mode = 'ingredients';
			group = null;
			continue;
		}
		if (isHead(line, STEPS_HEAD)) {
			mode = 'steps';
			// "To make the sauce" heads some steps; "Instructions" just starts them.
			const words = (HEADING.exec(line)?.[1] ?? line).trim();
			if (!BARE_STEPS_HEAD.test(words)) stepHeadNext = words.slice(0, 80);
			continue;
		}
		if (isHead(line, NOTES_HEAD) && (ingredients.length || steps.length)) {
			mode = 'notes';
			continue;
		}
		if (isHead(line, SKIP_HEAD) && (ingredients.length || steps.length)) mode = 'skip';
		if (mode === 'skip') continue;
		const m = mode === 'steps' || mode === 'notes' ? null : metaOf(line);
		if (m) {
			Object.assign(meta, m);
			continue;
		}
		if (mode === 'head') {
			// Without an Ingredients heading, the first two amount lines in a row start the ingredients.
			const next = lines.slice(n + 1).find(Boolean) ?? '';
			if (
				!hasIngredientsHead &&
				title &&
				AMOUNT.test(line.replace(BULLET, '')) &&
				AMOUNT.test(next.replace(BULLET, ''))
			) {
				mode = 'ingredients';
			} else {
				// "Recipe - Chicken Teriyaki", as a notes app titles a copied page: just the name.
				if (!title) title = (HEADING.exec(line)?.[1] ?? line).replace(/^recipe\s*[-–—:]\s*/i, '').trim();
				continue;
			}
		}
		if (mode === 'ingredients') {
			if (looksLikeStep(line)) mode = 'steps';
			else {
				const head = groupHead(line, lines.slice(n + 1).find(Boolean));
				if (head) {
					group = head.slice(0, 80);
					continue;
				}
				const one = parseIngredient(line, group);
				if (one && ingredients.length < 100) ingredients.push(one);
				continue;
			}
		}
		if (mode === 'steps') {
			const head = stepHead(line, lines.slice(n + 1).find(Boolean) ?? '', numbered);
			if (head) {
				stepHeadNext = head.slice(0, 80);
				continue;
			}
			const isNumbered = NUMBERED.test(line);
			const words = line.replace(NUMBERED, '').replace(BULLET, '').trim();
			if (!words) continue; // "Step 1" on its own line
			numbered ||= isNumbered;
			// In numbered steps, an unnumbered line carries on the step before it.
			if (numbered && !isNumbered && steps.length && !stepHeadNext) steps[steps.length - 1] += ` ${words}`;
			else if (steps.length < 60) {
				if (stepHeadNext && stepHeads.length < 30) stepHeads.push({ at: steps.length, title: stepHeadNext });
				stepHeadNext = null;
				steps.push(words);
			}
			continue;
		}
		notes.push(line.replace(BULLET, ''));
	}
	if (!ingredients.length || !steps.length) return null;
	const trimmed = steps.map((s) => s.slice(0, 2000));
	const fields = {
		title: (title || 'Recipe').slice(0, 120),
		ingredients,
		steps: trimmed,
		...(stepHeads.length ? { stepHeads } : {}),
	};
	const total = meta.total ?? (meta.prep || meta.cook ? (meta.prep ?? 0) + (meta.cook ?? 0) : null);
	return {
		...fields,
		servings: meta.servings && meta.servings <= 100 ? meta.servings : null,
		totalMinutes: total !== null && total <= 10000 ? total : null,
		activeMinutes: (meta.active ?? meta.prep ?? null) !== null ? Math.min(meta.active ?? meta.prep!, 10000) : null,
		notes: notes.length ? notes.join('\n').slice(0, 4000) : null,
		prepAhead: prepAheadOf([...trimmed, ...notes]),
		...tagsOf(fields),
		sourceUrl: null,
	};
}

// ---- A page's recipe data -------------------------------------------------------

const ENTITIES: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	frac12: '½',
	frac14: '¼',
	frac34: '¾',
	frac13: '⅓',
	frac23: '⅔',
	frac18: '⅛',
	deg: '°',
	ndash: '–',
	mdash: '—',
	rsquo: '’',
	lsquo: '‘',
	rdquo: '”',
	ldquo: '“',
	hellip: '…',
};

/** Text from a page: its tags dropped, its &amp;s and &#39;s back to letters, its spaces tidied. */
export function pageWords(v: unknown): string {
	if (typeof v !== 'string') return '';
	return v
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (all, e: string) => {
			if (e[0] === '#') {
				const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
				return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
			}
			return ENTITIES[e.toLowerCase()] ?? all;
		})
		.replace(/[ \t\u00a0]+/g, ' ')
		.replace(/\s*\n\s*/g, '\n')
		.trim();
}

/** A recipe plugin's notes on a line, tidied: "((Note 1))" and "(, sliced)" are the page's, not the cook's. */
const tidyNotes = (line: string) =>
	line
		.replace(/\s*\((?:see )?notes?\s*\d*\)/gi, '')
		.replace(/\(\s*\(/g, '(')
		.replace(/\)\s*\)/g, ')')
		.replace(/\(\s*,\s*/g, '(')
		.replace(/\s*\(\s*\)/g, '')
		.trim();

/**
 * The steps in a page's recipeInstructions: words, a list, HowToStep {text} or HowToSection {name,
 * itemListElement}, a section's name heading its steps.
 */
function stepsOf(v: unknown, out: { steps: string[]; heads: StepHead[] } = { steps: [], heads: [] }) {
	if (typeof v === 'string')
		out.steps.push(
			...pageWords(v)
				.split('\n')
				.map((s) => s.replace(NUMBERED, '').trim())
				.filter(Boolean),
		);
	else if (Array.isArray(v)) for (const x of v) stepsOf(x, out);
	else if (v && typeof v === 'object') {
		const o = v as Record<string, unknown>;
		if (o.itemListElement) {
			const at = out.steps.length;
			stepsOf(o.itemListElement, out);
			const name = typeof o.name === 'string' ? pageWords(o.name).trim() : '';
			// "Instructions" over them all says nothing.
			if (name && out.steps.length > at && !BARE_STEPS_HEAD.test(name))
				out.heads.push({ at, title: name.slice(0, 80) });
		} else stepsOf(o.text ?? o.name, out);
	}
	return out;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

/** What a page's recipeCategory says the meal is, when it says. */
const MEAL_CATEGORY: [Meal, RegExp][] = [
	['breakfast', /breakfast|brunch/i],
	['dessert', /dessert|baking|sweet/i],
	['side', /side/i],
	['snack', /snack|appeti[sz]er/i],
	['lunch', /lunch/i],
	['dinner', /dinner|main|entr[eé]e|supper/i],
];

/**
 * A recipe from a page's recipe data (schema.org Recipe, which most recipe sites give search engines):
 * name, recipeYield, times, recipeIngredient, recipeInstructions, recipeCategory and recipeCuisine. Null when
 * it hasn't both ingredients and steps.
 */
export function fromRecipeData(data: Record<string, unknown>, sourceUrl: string | null = null): RecipeFields | null {
	const ingredients = list(data.recipeIngredient ?? data.ingredients)
		.map((i) => parseIngredient(tidyNotes(pageWords(i))))
		.filter((i): i is Ingredient => !!i)
		.slice(0, 100);
	const found = stepsOf(data.recipeInstructions);
	const steps = found.steps.map((s) => s.slice(0, 2000)).slice(0, 60);
	const stepHeads = found.heads.filter((h) => h.at < steps.length).slice(0, 30);
	if (!ingredients.length || !steps.length) return null;
	const title = (pageWords(list(data.name)[0]) || 'Recipe').slice(0, 120);
	const minutes = (v: unknown) => (typeof v === 'string' ? minutesOf(v) : null);
	const prep = minutes(data.prepTime);
	const cook = minutes(data.cookTime);
	const total = minutes(data.totalTime) ?? (prep || cook ? (prep ?? 0) + (cook ?? 0) : null);
	const servings = list(data.recipeYield)
		.map((y) => (typeof y === 'number' ? y : Number(/\d+/.exec(String(y))?.[0])))
		.find((n) => n >= 1 && n <= 100);
	const tags = tagsOf({ title, ingredients, steps });
	const category = list(data.recipeCategory).map(pageWords).join(' ');
	const meal = MEAL_CATEGORY.find(([, re]) => re.test(category))?.[0] ?? tags.meal;
	// The page's own cuisine, when it's one we name.
	const cuisines = list(data.recipeCuisine)
		.flatMap((c) => pageWords(c).split(/\s*,\s*/))
		.map((c) => CUISINES.find(([name]) => name.toLowerCase() === c.toLowerCase())?.[0])
		.filter((c): c is string => !!c && !tags.types.includes(c));
	return {
		title,
		servings: servings ? Math.round(servings) : null,
		totalMinutes: total !== null && total <= 10000 ? total : null,
		activeMinutes: prep !== null && prep <= 10000 ? prep : null,
		ingredients,
		steps,
		...(stepHeads.length ? { stepHeads } : {}),
		notes: null,
		prepAhead: prepAheadOf(steps),
		...tags,
		types: [...tags.types, ...cuisines].slice(0, 8),
		meal,
		sourceUrl,
	};
}
