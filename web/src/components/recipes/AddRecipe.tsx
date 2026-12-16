import { useEffect, useRef, useState, type RefObject } from 'react';
import SeePlans from '../settings/SeePlans';
import { api, needsPremium, problemText, type RecipeImage } from '../../lib/api';
import { useRecipeActions, useRecipeReading, useRecipes, useSmartLimit, useSpaceLimit } from '../../lib/queries';
import LimitNote from '../settings/LimitNote';
import { fromBase64, pasted, toJpeg } from '../../lib/recipes';
import { parseRecipeText } from '../../../../shared/recipeParse.ts';
import { fromLink } from '../../lib/sameLink';
import { addStepPhotos, copyOf, sharedLink, type SharedCopy } from '../../lib/sharedCopy';
import { useQueryClient } from '@tanstack/react-query';
import { alreadyRead, keepRead } from '../../lib/readOnce';
import { useStop } from '../../lib/useStop';
import { NEEDS_INTERNET, useOnline } from '../../lib/useOnline';
import { UP_TO_TABLET, useMediaQuery } from '../../lib/useMediaQuery';
import type { Recipe, RecipeDraft, RecipeFields } from '../../lib/types';
import Sheet from '../ui/Sheet';
import { Loading, Skeleton, SkeletonLines } from '../ui/Skeleton';
import Problem from '../ui/Problem';
import RecipeForm from './RecipeForm';
import sheet from '../ui/styles/Sheet.module.css';
import s from './Recipes.module.css';
import { Button } from '../ui/Button';
import { Field, TextArea } from '../ui/Field';
import { CloseButton } from '../ui/CloseButton';

/** As much as the server reads at once (MAX_RECIPE_TEXT in shared/recipes.ts, which would bring zod along). */
const MAX_PASTE = 60_000;

/** A recipe from nothing, to type in. */
const BLANK: RecipeFields = {
	title: '',
	servings: null,
	totalMinutes: null,
	activeMinutes: null,
	ingredients: [],
	steps: [],
	notes: null,
	prepAhead: [],
	proteins: [],
	vegetables: [],
	types: [],
	meal: 'dinner',
	sourceUrl: null,
};

type Step =
	| { kind: 'source' }
	| { kind: 'reading' }
	| {
			kind: 'check';
			recipe: RecipeFields;
			pictures: RecipeImage[];
			cover: RecipeImage | null;
			/** Someone's shared recipe (its link pasted): its steps' photos, added once it's saved. */
			stepPictures?: SharedCopy['steps'];
	  };

/**
 * Adding a recipe: pick pictures (screenshots, a cookbook page; a recipe over several in order) or paste a
 * link or the recipe's own words (a note), and Claude reads it into a draft (server/recipes.ts). The dish's
 * own photo is cut out as the cover. Then it's checked and fixed before it's kept: nothing is saved until Save recipe. Without Claude on the
 * server, it's typed in (with the pictures kept).
 */
export default function AddRecipe({
	dropped,
	onBack,
	unfinished,
	haveLabel = 'Open it',
	onClose,
	onAdded,
}: {
	/** Pictures dropped onto the page, or from Snap it: read straight away. */
	dropped?: File[] | null;
	/** From Snap it: back to its photo, to pick flyer instead or retake it. */
	onBack?: () => void;
	/** Kept true while there's something to lose: a draft, one being read, or words pasted. */
	unfinished?: RefObject<boolean>;
	/** What picking a recipe that's in the book already does (onAdded with it). */
	haveLabel?: string;
	onClose: () => void;
	onAdded: (r: Recipe) => void;
}) {
	const readingQuery = useRecipeReading();
	const reading = readingQuery.data;
	const online = useOnline();
	const { add } = useRecipeActions();
	const qc = useQueryClient();
	const stop = useStop();
	const [step, setStep] = useState<Step>({ kind: 'source' });
	const [paste, setPaste] = useState('');
	const recipes = useRecipes().data ?? [];
	// The link pasted is one that's in the book already: this recipe.
	const [have, setHave] = useState<Recipe | null>(null);
	const [problem, setProblem] = useState<string | null>(null);
	// Pasted words code couldn't find a recipe in: reading them another way (a month's read) is offered.
	const [notFound, setNotFound] = useState(false);
	// It's a Free plan's limit: See plans goes with it.
	const [limit, setLimit] = useState(false);
	// The month's recipe reads, said before starting: once used, pictures are kept to type it in, and pasting waits.
	const smart = useSmartLimit();
	const usedUp = smart?.state === 'used';
	// The family's photo space: a recipe's pictures go in it.
	const space = useSpaceLimit();
	useEffect(() => {
		if (!unfinished) return;
		unfinished.current = step.kind !== 'source' || !!paste.trim();
		return () => {
			unfinished.current = false;
		};
	}, [unfinished, step, paste]);
	const tooLong = paste.trim().length > MAX_PASTE;
	// Pasted words are read here, by code (offline too); a link needs the internet.
	const isLink = 'url' in pasted(paste);
	const pick = useRef<HTMLInputElement>(null);
	// A tablet upright or smaller: both steps fill the screen (like an open recipe), × pinned at the top.
	const full = useMediaQuery(UP_TO_TABLET) ? sheet.full : undefined;

	/** Pictures (shrunk to JPEG first, so they're quick to send) into a draft. */
	async function readPictures(files: File[]) {
		const signal = stop();
		setProblem(null);
		setStep({ kind: 'reading' });
		try {
			const pictures = await Promise.all(files.map((f) => toJpeg(f)));
			// Off on the server: typed in, with the pictures kept. Not known (it couldn't be asked, offline
			// say): try anyway, so a problem is said rather than a blank form.
			if ((reading && !reading.on) || usedUp) return setStep({ kind: 'check', recipe: BLANK, pictures, cover: null });
			const draft = alreadyRead<RecipeDraft>('recipe', files) ?? (await api.readRecipe({ images: pictures }, signal));
			keepRead('recipe', files, draft);
			setStep({ kind: 'check', recipe: draft.recipe, pictures, cover: await cutCover(draft, pictures) });
		} catch (err) {
			if (signal.aborted) return;
			setLimit(needsPremium(err));
			setProblem(problemText(err, "Couldn't read those pictures."));
			setStep({ kind: 'source' });
		}
	}

	// Dropped pictures: read them once it's known whether Claude can, or that it can't be asked (each drop once).
	const handled = useRef<File[] | null>(null);
	// Closing stops the reading (useStop): opened again (React's dev mode does), it has to be read after all.
	useEffect(
		() => () => {
			handled.current = null;
		},
		[],
	);
	useEffect(() => {
		if (!dropped?.length || readingQuery.isFetching || handled.current === dropped) return;
		handled.current = dropped;
		void readPictures(dropped);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [dropped, reading, readingQuery.isFetching]);

	/**
	 * What's pasted into a draft. It stays in the box if it can't be read, so it needn't be copied again. Words
	 * are read by code here; `ask` reads them another way (one of the month's reads), only when tapped.
	 */
	async function readPaste(again = false, ask = false) {
		const from = pasted(paste);
		if ('text' in from && !ask) {
			const found = parseRecipeText(from.text);
			setProblem(null);
			setNotFound(!found);
			if (found) setStep({ kind: 'check', recipe: found, pictures: [], cover: null });
			return;
		}
		setNotFound(false);
		// Someone's Sprig recipe link: their recipe and its photos, as they are (no read used).
		const theirs = 'url' in from ? sharedLink(from.url) : null;
		if (theirs) {
			const signal = stop();
			setProblem(null);
			setHave(null);
			setStep({ kind: 'reading' });
			try {
				const c = await copyOf(theirs.household, theirs.secret);
				if (signal.aborted) return;
				return setStep({ kind: 'check', recipe: c.recipe, pictures: [], cover: c.cover, stepPictures: c.steps });
			} catch (err) {
				if (signal.aborted) return;
				setProblem(problemText(err, "Couldn't open that recipe link."));
				return setStep({ kind: 'source' });
			}
		}
		// In the book already: said first, as reading it again costs.
		const mine = 'url' in from && !again ? fromLink(recipes, from.url) : undefined;
		setHave(mine ?? null);
		if (mine) return;
		const signal = stop();
		setProblem(null);
		setStep({ kind: 'reading' });
		try {
			// A link's recipe data is read free; only a page without it (or pasted words) uses one of the month's reads.
			const free = 'url' in from ? (await api.readLink(from.url, signal)).draft : null;
			if (!free && 'url' in from && (usedUp || reading?.on === false)) {
				setLimit(usedUp && !!smart?.premium);
				setProblem(`Sprig can't read that page for free. ${usedUp ? smart!.text : 'You can type it in instead.'}`);
				return setStep({ kind: 'source' });
			}
			const draft = free ?? (await api.readRecipe(from, signal));
			// The page's own photo of the dish, as a JPEG like the rest.
			const cover = draft.image ? await toJpeg(fromBase64(draft.image)).catch(() => null) : null;
			setStep({ kind: 'check', recipe: draft.recipe, pictures: [], cover });
		} catch (err) {
			if (signal.aborted) return;
			setLimit(needsPremium(err));
			setProblem(problemText(err, 'url' in from ? "Couldn't read that link." : "Couldn't read that recipe."));
			setStep({ kind: 'source' });
		}
	}

	const backToPhoto = onBack && !add.isPending && (
		<Button variant="link" size="sm" onClick={onBack}>
			‹ Back to the photo
		</Button>
	);

	if (step.kind === 'check') {
		const all = [...step.pictures, ...(step.cover ? [step.cover] : [])];
		return (
			// Not saved yet: a stray tap outside mustn't lose it.
			<Sheet label="Check the recipe" onClose={onClose} keepOpen className={full}>
				<RecipeForm
					title={step.recipe.title ? 'Check the recipe' : 'New recipe'}
					initial={step.recipe}
					saving={add.isPending}
					onCancel={onClose}
					above={
						<>
							{backToPhoto}
							{!!step.stepPictures?.length && (
								<p className={s.hint}>
									{step.stepPictures.length === 1
										? 'Its step photo comes too.'
										: `Its ${step.stepPictures.length} step photos come too.`}
								</p>
							)}
							{all.length > 0 && (
								<div className={s.pictures}>
									{all.map((p, i) => (
										<img
											key={i}
											src={`data:${p.mediaType};base64,${p.data}`}
											alt=""
											className={step.cover === p ? s.coverPick : undefined}
										/>
									))}
								</div>
							)}
						</>
					}
					onSave={(recipe) =>
						add.mutate(
							// The cut-out cover goes last, and is the one shown on the card.
							{ recipe, images: all, cover: step.cover ? all.length - 1 : null },
							{
								onSuccess: (saved) => {
									onClose();
									onAdded(saved);
									// A shared recipe's step photos, after it (the recipe's there either way).
									if (step.stepPictures?.length)
										void addStepPhotos(saved.id, step.stepPictures).then(() =>
											qc.invalidateQueries({ queryKey: ['recipes'] }),
										);
								},
							},
						)
					}
				/>
			</Sheet>
		);
	}

	return (
		<Sheet label="Add a recipe" onClose={onClose} keepOpen={step.kind === 'reading'} className={full}>
			<header className={sheet.head}>
				<h2 className={sheet.heading}>Add a recipe</h2>
				<CloseButton onClick={onClose} />
			</header>
			{backToPhoto}
			{step.kind === 'reading' ? (
				<Loading label="Reading the recipe">
					<p className={s.hint}>Reading the recipe…</p>
					<Skeleton height="10rem" />
					<SkeletonLines count={5} />
				</Loading>
			) : (
				<div className={s.sources}>
					{problem && <Problem message={problem} action={limit && <SeePlans />} />}
					{!problem && <LimitNote limit={smart} />}
					<LimitNote limit={space} />
					{!online && reading?.on !== false && (
						<Problem
							message={`Reading pictures and links: ${NEEDS_INTERNET} You can still paste a recipe's words or type it in.`}
						/>
					)}
					<button
						type="button"
						className={s.source}
						disabled={!online && reading?.on !== false}
						onClick={() => pick.current?.click()}
					>
						<span aria-hidden="true">📸</span>
						<span>
							<b>From pictures</b>
							<span className={s.hint}>
								Screenshots or a photo of a cookbook page. Pick them in order if it runs over a few.
							</span>
						</span>
					</button>
					<input
						ref={pick}
						type="file"
						accept="image/*"
						multiple
						hidden
						onChange={(e) => {
							const files = [...(e.target.files ?? [])].slice(0, 6);
							e.target.value = '';
							if (files.length) void readPictures(files);
						}}
					/>
					<form
						className={s.pasteForm}
						onSubmit={(e) => {
							e.preventDefault();
							if (paste.trim()) void readPaste();
						}}
					>
						<Field
							label="Or paste a recipe or a link"
							hint="Copy a whole recipe from your notes, one at a time. Photos can be added once it's saved."
						>
							{/* No maxLength: it would cut a long paste short without saying. */}
							<TextArea
								rows={5}
								value={paste}
								onChange={(e) => {
									setPaste(e.target.value);
									setHave(null);
									setNotFound(false);
								}}
							/>
						</Field>
						{tooLong && <Problem message="That's too long to read at once. Paste one recipe at a time." />}
						{notFound && (
							<div role="status" className={s.notFound}>
								<p>Sprig couldn't find the ingredients and steps in that.</p>
								<p className={s.hint}>Put “Ingredients” and “Steps” above each part and read it again.</p>
								{reading?.on && (
									<>
										<p className={s.hint}>Or read it another way: this uses one of the month's recipe reads.</p>
										<Button disabled={!online || usedUp} onClick={() => void readPaste(false, true)}>
											Read it another way
										</Button>
									</>
								)}
							</div>
						)}
						{have ? (
							<div role="status">
								<p className={s.hint}>You already have this: {have.title}.</p>
								<div className={sheet.actions}>
									<Button disabled={!online} onClick={() => void readPaste(true)}>
										Read it again
									</Button>
									<Button
										variant="primary"
										onClick={() => {
											onClose();
											onAdded(have);
										}}
									>
										{haveLabel}
									</Button>
								</div>
							</div>
						) : (
							<Button variant="primary" type="submit" disabled={!paste.trim() || tooLong || (isLink && !online)}>
								Read
							</Button>
						)}
					</form>
					<Button
						variant="link"
						size="sm"
						className={s.textLink}

						onClick={() => setStep({ kind: 'check', recipe: BLANK, pictures: [], cover: null })}
					>
						Or type it in
					</Button>
					{reading && !reading.on && (
						<p className={s.hint}>
							Reading pictures, and pages and words code can't read, needs Claude on the server (ANTHROPIC_API_KEY); for
							now pictures are kept as they are.
						</p>
					)}
				</div>
			)}
		</Sheet>
	);
}

/** The dish's photo inside a picture, cut out for the cover (when Claude found one). */
async function cutCover(draft: RecipeDraft, pictures: RecipeImage[]) {
	const box = draft.cover;
	const from = box && pictures[box.image];
	if (!box || !from || box.width < 0.05 || box.height < 0.05) return null;
	const clamp = (n: number) => Math.min(1, Math.max(0, n));
	return toJpeg(fromBase64(from), {
		x: clamp(box.x),
		y: clamp(box.y),
		width: Math.min(box.width, 1 - clamp(box.x)),
		height: Math.min(box.height, 1 - clamp(box.y)),
	}).catch(() => null);
}
