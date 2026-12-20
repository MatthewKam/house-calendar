import { useCallback, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { useTopWhileTyping } from '../../lib/useTopWhileTyping';
import { PHONE } from '../../lib/useMediaQuery';
import Fab from '../nav/Fab';
import { useBackStep } from '../../lib/useBackStep';
import { hideBack, step } from '../../lib/usePage';
import { useImageDrop } from '../../lib/useFlyerDrop';
import { useMeals, useMembers, useRecipeReading, useRecipes } from '../../lib/queries';
import DishIdeas from './DishIdeas';
import PlanAhead from './PlanAhead';
import { mealLabel, plannedOn, takeWanted } from '../../lib/meals';
import { dayKey } from '../../lib/dates';
import { useNow } from '../../lib/useNow';
import { flags } from '../../lib/allergies';
import {
	coverOf,
	longestPrep,
	mealPicture,
	matchesSearch,
	minutesText,
	OVERNIGHT,
	prepBadge,
	tagEmoji,
} from '../../lib/recipes';
import type { Recipe } from '../../lib/types';
import { CardsIcon, ListIcon, RowsIcon, SearchIcon } from '../ui/icons';
import { Loading, Skeleton } from '../ui/Skeleton';
import Problem, { loadProblem } from '../ui/Problem';
import AddRecipe from './AddRecipe';
import RecipePages, { PAGE_SIZE } from './RecipePages';
import { allProgress, progressText, saveProgress } from '../../lib/recipeProgress';
import RecipeView from './RecipeView';
import { feel, tapArea } from '../../lib/haptics';
import s from './Recipes.module.css';
import { Segmented } from '../ui/Segmented';
import { Input, Select } from '../ui/Field';
import { Button } from '../ui/Button';
import ConfirmDialog from '../ui/ConfirmDialog';
import { TourSpot } from '../tour/Tour';
import { useTourScene } from '../../lib/tour';

/**
 * The time there is, and which recipes fit it: up to so many minutes, or the long ones (over an hour). A
 * recipe with no time given fits only "Any time".
 */
const TIMES: { label: string; fits: (minutes: number) => boolean }[] = [
	{ label: 'Up to 15 min', fits: (m) => m <= 15 },
	{ label: 'Up to 30 min', fits: (m) => m <= 30 },
	{ label: 'Up to 45 min', fits: (m) => m <= 45 },
	{ label: 'Up to 1 hr', fits: (m) => m <= 60 },
	{ label: 'Over 1 hr', fits: (m) => m > 60 },
];

type Prep = '' | 'tonight' | 'ahead';
const TAB = 'sprig:recipes-tab';
type View = 'cards' | 'list' | 'rows';
const VIEW = 'sprig:recipes-view';
const VIEWS: { view: View; label: string; Icon: () => JSX.Element }[] = [
	{ view: 'cards', label: 'Cards', Icon: CardsIcon },
	{ view: 'rows', label: 'Pictures and words', Icon: RowsIcon },
	{ view: 'list', label: 'List', Icon: ListIcon },
];

/**
 * The family's recipes (docs/recipes.md), in two tabs. Recipes: each saved recipe as a card with its picture
 * (and a badge for prep the night before or earlier), narrowed by the time there is, the meal, a protein or
 * a type, prep ahead, or a tag. Plan ahead: the days ahead, to put recipes on. A grown-up adds a recipe from
 * pictures or a link (the round + at the bottom right, or on phones the bar's +).
 */
export default function RecipesPage({
	parent,
	plusInBar,
	addNow,
	onAdding,
	snapped,
	onSnapped,
	onSnapBack,
}: {
	parent: boolean;
	/** Phones: the bar's + has Add a recipe, so there's no round + at the bottom right. */
	plusInBar?: boolean;
	/** Add a recipe asked for elsewhere (the phone's +): opened here, and then `onAdding`. */
	addNow?: boolean;
	onAdding?: () => void;
	/** Pictures of a recipe from Snap it: read here straight away, and then `onSnapped`. */
	snapped?: File[] | null;
	onSnapped?: () => void;
	/** Back to Snap it with those pictures. */
	onSnapBack?: (photos: File[]) => void;
}) {
	const recipesQuery = useRecipes();
	const recipes = recipesQuery.data ?? [];
	const [adding, setAdding] = useState(false);
	useEffect(() => {
		if (!addNow) return;
		setAdding(true);
		onAdding?.();
	}, [addNow, onAdding]);
	// Dish ideas open (from a themed day: for its kind).
	const [ideas, setIdeas] = useState<{ kind: string } | null>(null);
	const reading = useRecipeReading().data;
	// Pictures dropped onto the page (a computer, or a tablet beside Photos): straight into reading.
	const [dropped, setDropped] = useState<File[] | null>(null);
	// Which of them came from Snap it (it can be gone back to).
	const [fromSnap, setFromSnap] = useState(false);
	// Pictures that came while a recipe was unfinished in Add a recipe: asking before they replace it.
	const unfinished = useRef(false);
	const [waiting, setWaiting] = useState<{ images: File[]; snap: boolean } | null>(null);
	// Counts the times pictures were taken: each is a fresh Add a recipe, so what was in it never comes back.
	const [taken, setTaken] = useState(0);
	const take = useCallback((images: File[], snap: boolean) => {
		setWaiting(null);
		setTaken((n) => n + 1);
		setFromSnap(snap);
		setDropped(images);
		setAdding(true);
	}, []);
	const offer = useCallback(
		(images: File[], snap: boolean) => {
			if (unfinished.current) setWaiting({ images, snap });
			else take(images, snap);
		},
		[take],
	);
	useEffect(() => {
		if (!snapped) return;
		offer(snapped, true);
		onSnapped?.();
	}, [snapped, onSnapped, offer]);
	const takeDrop = useCallback((images: File[]) => offer(images.slice(0, 6), false), [offer]);
	const notAPicture = useCallback(() => {}, []);
	const dragging = useImageDrop(parent, takeDrop, notAPicture);
	// The recipe open; one asked for from elsewhere (the calendar, Today) opens first.
	const [open, setOpen] = useState<string | null>(takeWanted);
	// The recipes' scrolling area: a page picked, or a search, starts from its top.
	const scroller = useRef<HTMLDivElement>(null);
	// On a phone, the search stays at the top while typing, what's found under it.
	const filters = useRef<HTMLDivElement>(null);
	const searchToTop = useTopWhileTyping(filters);
	// Filters: one chip from each row at most.
	// Which of TIMES (its place), or null for any time.
	const [time, setTime] = useState<number | null>(null);
	const [tag, setTag] = useState<string | null>(null);
	const [familyTag, setFamilyTag] = useState<string | null>(null);
	// Ready tonight (no prep the night before or earlier), or only the ones that need it.
	const [prep, setPrep] = useState<Prep>('');
	// The search box, folded away until its icon is tapped; folding it away again clears it.
	const [searching, setSearching] = useState(false);
	const [search, setSearch] = useState('');
	const closeSearch = () => {
		setSearching(false);
		setSearch('');
	};
	const searchButton = useRef<HTMLButtonElement>(null);
	// The tab, remembered on this device.
	const [tab, setTab] = useState<'recipes' | 'plan'>(() => {
		try {
			return localStorage.getItem(TAB) === 'plan' ? 'plan' : 'recipes';
		} catch {
			return 'recipes';
		}
	});
	// Cards, a list, or rows, remembered on this device.
	const [view, setView] = useState<View>(() => {
		try {
			const kept = localStorage.getItem(VIEW);
			return VIEWS.some((v) => v.view === kept) ? (kept as View) : 'cards';
		} catch {
			return 'cards';
		}
	});
	const pickView = (next: View) => {
		setView(next);
		try {
			localStorage.setItem(VIEW, next);
		} catch {
			// Not kept (a private window): cards next time.
		}
	};
	const pickTab = (next: 'recipes' | 'plan') => {
		setTab(next);
		closeSearch();
		try {
			localStorage.setItem(TAB, next);
		} catch {
			// Not kept (a private window): Recipes next time.
		}
	};
	// The kinds worth showing: the meals, proteins and types the recipes have; and the family's own tags.
	const tags = [...new Set(recipes.flatMap((r) => [r.meal, ...r.proteins, ...r.types]))].sort();
	const familyTags = [...new Set(recipes.flatMap((r) => r.tags))].sort((a, b) => a.localeCompare(b));
	const shown = recipes.filter(
		(r) =>
			(time === null || (!!r.totalMinutes && TIMES[time].fits(r.totalMinutes))) &&
			(tag === null || r.meal === tag || r.proteins.includes(tag) || r.types.includes(tag)) &&
			(familyTag === null || r.tags.includes(familyTag)) &&
			matchesSearch(r, search) &&
			(prep === '' || (prep === 'tonight') === longestPrep(r) < OVERNIGHT),
	);
	const opened = recipes.find((r) => r.id === open) ?? null;
	// The tour shows the first recipe (its groceries, cooking and sharing), without it being a step of its own.
	const tourRecipe = useTourScene().recipe ? (recipes[0] ?? null) : null;
	const onScreen = opened ?? tourRecipe;
	// An open recipe is a step of its own: Back or a swipe closes it before leaving Recipes. Not the one a
	// link brought us here for (a meal on Today): Back from it goes straight back where the link was.
	// Its ‹ Back is on the recipe only: Recipes behind it takes the link's way back for it, so it shows none.
	const linked = useRef(open !== null && step().from ? { id: open, from: step().from! } : null);
	useLayoutEffect(() => {
		if (linked.current) hideBack();
	}, []);
	useBackStep(!!opened && opened.id !== linked.current?.id, () => setOpen(null));
	// Recipes left partway on this device (read again as one closes, or one is cleared).
	const [, setCleared] = useState(0);
	const viewing = allProgress().flatMap((p) => {
		const r = recipes.find((x) => x.id === p.id);
		return r ? [{ r, p }] : [];
	});
	// What's being cooked today (Cook today, or planned for today): a plain list at the top.
	const today = dayKey(useNow());
	const cookingToday = plannedOn(useMeals().data, today).flatMap((m) => {
		const r = recipes.find((x) => x.id === m.recipeId);
		return r ? [{ m, r }] : [];
	});

	return (
		<section className={s.page} aria-label="Recipes" {...tapArea}>
			<header className={s.pageHead}>
				<h1 className={s.pageTitle}>Recipes</h1>
				<span className={s.headButtons}>
					{/* Out of ideas: dishes to try (with Claude on the server). */}
					{parent && reading?.on && (
						<Button icon="✨" onClick={() => setIdeas({ kind: '' })} data-tour="recipes-ideas">
							Dish ideas
						</Button>
					)}
				</span>
			</header>
			{parent && !plusInBar && <Fab label="Add a recipe" onClick={() => setAdding(true)} />}

			{/* Two tabs: the recipes saved over time, and the days ahead to put them on. */}
			<TourSpot id="recipes-plan">
				<Segmented
					tabs
					className={s.pageTabs}
					label="Recipes or plan ahead"
					value={tab}
					onChange={pickTab}
					options={[
						{ id: 'recipes', label: 'Recipes' },
						{ id: 'plan', label: 'Plan ahead' },
					]}
				/>
			</TourSpot>
			{tab === 'plan' ? (
				<div className={s.scroll}>
					<PlanAhead
						recipes={recipes}
						parent={parent}
						kinds={[...tags, ...familyTags]}
						onOpen={setOpen}
						onIdeas={(kind) => setIdeas({ kind })}
					/>
				</div>
			) : (
				<div className={s.scroll} ref={scroller}>
					{cookingToday.length > 0 && (
						<section className={s.viewing} aria-label="Cooking today">
							<h2 className={s.viewingTitle}>Cooking today</h2>
							<ul className={s.todayList}>
								{cookingToday.map(({ m, r }) => (
									<li key={m.id}>
										<button type="button" className={s.todayRow} onClick={() => setOpen(r.id)}>
											<span className={s.todayMeal}>{mealLabel(m.meal)}</span>
											<span className={s.todayTitle}>{r.title}</span>
										</button>
									</li>
								))}
							</ul>
						</section>
					)}
					{viewing.length > 0 && (
						<section className={s.viewing} aria-label="Currently viewing">
							<h2 className={s.viewingTitle}>Currently viewing</h2>
							<ul className={s.viewingList}>
								{viewing.map(({ r, p }) => {
									const cover = coverOf(r);
									return (
										<li key={r.id} className={s.viewingCard}>
											<button type="button" className={s.viewingOpen} onClick={() => setOpen(r.id)}>
												{cover ? (
													<img className={s.viewingImage} src={cover.thumbUrl} alt="" />
												) : (
													<span className={`${s.viewingImage} ${s.defaultPicture}`} aria-hidden="true">
														{mealPicture(r.meal)}
													</span>
												)}
												<span className={s.cardText}>
													<span className={s.cardTitle}>{r.title}</span>
													<span className={s.cardMeta}>{progressText(p, r.ingredients.length, r.steps.length)}</span>
												</span>
											</button>
											<button
												type="button"
												className={s.viewingClear}
												aria-label={`Clear the ticks in ${r.title}`}
												title="Clear the ticks"
												onClick={() => {
													saveProgress(r.id, null);
													setCleared((n) => n + 1);
												}}
											>
												✕
											</button>
										</li>
									);
								})}
							</ul>
						</section>
					)}
					{recipes.length > 0 && (
						// Side by side: search, the time there is, a kind (a meal, a protein, a type), and the family's tags.
						<div ref={filters} className={s.filters}>
							<button
								ref={searchButton}
								type="button"
								className={s.searchButton}
								aria-label="Search recipes"
								title="Search recipes"
								aria-expanded={searching}
								onClick={() => {
									feel('select');
									if (searching) closeSearch();
									else setSearching(true);
								}}
							>
								<SearchIcon />
							</button>
							<Select
								aria-label="Time you have"
								value={time === null ? '' : String(time)}
								onChange={(e) => setTime(e.target.value ? Number(e.target.value) : null)}
							>
								<option value="">Any time</option>
								{TIMES.map(({ label }, i) => (
									<option key={label} value={String(i)}>
										{label}
									</option>
								))}
							</Select>

							{tags.length > 1 && (
								<Select
									className={s.kind}
									aria-label="Kind"
									value={tag ?? ''}
									onChange={(e) => setTag(e.target.value || null)}
								>
									<option value="">Any kind</option>
									{tags.map((t) => (
										<option key={t} value={t}>
											{t[0].toUpperCase() + t.slice(1)}
										</option>
									))}
								</Select>
							)}
							{recipes.some((r) => longestPrep(r) >= OVERNIGHT) && (
								<Select aria-label="Prep ahead" value={prep} onChange={(e) => setPrep(e.target.value as Prep)}>
									<option value="">Any prep</option>
									<option value="tonight">🍳 Ready tonight</option>
									<option value="ahead">🌙 Needs prep ahead</option>
								</Select>
							)}
							{familyTags.length > 0 && (
								<Select aria-label="Tag" value={familyTag ?? ''} onChange={(e) => setFamilyTag(e.target.value || null)}>
									<option value="">Any tag</option>
									{familyTags.map((t) => (
										<option key={t} value={t}>
											{tagEmoji(t)} {t}
										</option>
									))}
								</Select>
							)}
							{/* How the recipes show: cards, a list, or a small picture beside the words. */}
							<span className={s.views} role="group" aria-label="Show as">
								{VIEWS.map((v) => (
									<button
										key={v.view}
										type="button"
										className={s.viewButton}
										aria-label={v.label}
										title={v.label}
										aria-pressed={view === v.view}
										onClick={() => {
											if (view !== v.view) feel('select');
											pickView(v.view);
										}}
									>
										<v.Icon />
									</button>
								))}
							</span>
							{searching && (
								<Input
									type="search"
									className={s.searchBox}
									aria-label="Search recipes"
									placeholder="Search by name, ingredient or tag"
									value={search}
									autoFocus
									enterKeyHint="search"
									onChange={(e) => {
										setSearch(e.target.value);
										// What's found, from the top (on a phone, just under the search).
										if (window.matchMedia(PHONE).matches) searchToTop();
										else scroller.current?.scrollTo({ top: 0 });
									}}
									onKeyDown={(e) => {
										// Enter (the phone keyboard's Search): the keyboard goes, the recipes found stay.
										if (e.key === 'Enter') e.currentTarget.blur();
										if (e.key === 'Escape') {
											closeSearch();
											searchButton.current?.focus();
										}
									}}
								/>
							)}
						</div>
					)}
					{recipesQuery.isError ? (
						<Problem
							kind="page"
							message={loadProblem('recipes', recipesQuery.error)}
							onRetry={() => void recipesQuery.refetch()}
						/>
					) : recipesQuery.isPending ? (
						<Loading label="Loading recipes" className={s.grid}>
							{Array.from({ length: 6 }, (_, i) => (
								<Skeleton key={i} height="13rem" />
							))}
						</Loading>
					) : recipes.length === 0 ? (
						<p className={s.none}>
							No recipes yet.{' '}
							{parent
								? 'Tap ＋ Recipe to add one from a screenshot, a photo of a cookbook page, a link, or text you paste.'
								: 'A grown-up adds them.'}
						</p>
					) : shown.length === 0 && search.trim() ? (
						<p className={s.none}>
							No recipes match “{search.trim()}”
							{time !== null || tag !== null || familyTag !== null || prep !== '' ? ' with those filters.' : '.'}
						</p>
					) : shown.length === 0 ? (
						<p className={s.none}>Nothing fits those. Pick Any time, Any kind, Any prep or Any tag to see more.</p>
					) : (
						// A page at a time; back to page 1 when the search, the filters or the view change.
						<RecipePages
							key={[view, time, tag, familyTag, prep, search.trim()].join('|')}
							items={shown}
							size={PAGE_SIZE[view]}
							scroller={scroller}
							listClass={view === 'cards' ? s.grid : s.rows}
							render={(r) => (
								<RecipeCard
									recipe={r}
									view={view}
									onOpen={() => {
										feel('select');
										setOpen(r.id);
									}}
								/>
							)}
						/>
					)}
				</div>
			)}

			{adding && (
				<AddRecipe
					key={taken}
					unfinished={unfinished}
					dropped={dropped}
					onBack={
						fromSnap && dropped
							? () => {
									setAdding(false);
									setDropped(null);
									setFromSnap(false);
									onSnapBack?.(dropped);
								}
							: undefined
					}
					onClose={() => {
						setAdding(false);
						setDropped(null);
						setFromSnap(false);
					}}
					onAdded={(r) => setOpen(r.id)}
				/>
			)}
			{waiting && (
				<ConfirmDialog
					title="Leave the recipe you're adding?"
					confirmLabel="Read the new one"
					cancelLabel="Keep it"
					onConfirm={() => take(waiting.images, waiting.snap)}
					onCancel={() => {
						setWaiting(null);
						// Not lost: back at Snap it, for once the recipe's saved or as a flyer.
						if (waiting.snap) onSnapBack?.(waiting.images);
					}}
				>
					It isn't saved yet. Reading the new {waiting.images.length > 1 ? 'photos' : 'photo'} replaces it.
				</ConfirmDialog>
			)}
			{ideas && (
				<DishIdeas
					kinds={tags}
					kind={ideas.kind}
					onClose={() => setIdeas(null)}
					onOpenRecipe={(id) => {
						setIdeas(null);
						setOpen(id);
					}}
				/>
			)}
			{dragging && (
				<div className={s.drop} aria-live="polite">
					<span className={s.dropBox}>Drop the recipe's pictures</span>
				</div>
			)}
			{onScreen && (
				<RecipeView
					recipe={onScreen}
					parent={parent}
					back={
						onScreen.id === linked.current?.id ? { to: linked.current.from, onBack: () => history.back() } : undefined
					}
					onClose={() => {
						// Closed by hand: opened again, it's a step like any other.
						linked.current = null;
						setOpen(null);
					}}
				/>
			)}
		</section>
	);
}

/** "korean" → "Korean". */
const capital = (w: string | null) => (w ? w[0].toUpperCase() + w.slice(1) : null);

/**
 * A recipe among the others: its picture (big on a card, small beside the words in rows, none in a list),
 * name, time and kind, prep ahead, and the family's tags.
 */
function RecipeCard({ recipe: r, view, onOpen }: { recipe: Recipe; view: View; onOpen: () => void }) {
	// Someone's allergy in it: a ⚠ on the card, with who.
	const people = useMembers().data ?? [];
	const warn = flags(r.ingredients, people).map((f) => f.person.name);
	const cover = coverOf(r);
	const badge = prepBadge(r);
	return (
		<button
			type="button"
			className={`${s.card} ${view === 'list' ? s.cardList : view === 'rows' ? s.cardRow : ''}`}
			onClick={onOpen}
		>
			{/* A list is words only. */}
			{view === 'list' ? null : cover ? (
				<img className={s.cardImage} src={cover.thumbUrl} alt="" loading="lazy" />
			) : (
				// No main photo: a picture of its meal.
				<span className={`${s.cardImage} ${s.defaultPicture}`} aria-hidden="true">
					{mealPicture(r.meal)}
				</span>
			)}
			<span className={s.cardText}>
				<span className={s.cardTitle}>{r.title}</span>
				{warn.length > 0 && <span className={s.cardWarn}>⚠ Allergy: {warn.join(', ')}</span>}
				{r.tags.length > 0 && (
					<span className={s.cardTags}>
						{r.tags.map((t) => (
							<span key={t} className={s.familyTag}>
								<span aria-hidden="true">{tagEmoji(t)}</span> {t}
							</span>
						))}
					</span>
				)}
				{badge && <span className={s.cardPrep}>{badge}</span>}
				<span className={s.cardMeta}>
					{[
						r.rating !== null ? `★ ${r.rating}` : null,
						r.totalMinutes ? minutesText(r.totalMinutes) : null,
						capital(r.types[0] ?? r.proteins[0] ?? null),
						r.cooked.times > 0 ? `made ${r.cooked.times}×` : null,
					]
						.filter(Boolean)
						.join(' · ')}
				</span>
			</span>
		</button>
	);
}
