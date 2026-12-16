import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, problemText } from '../../lib/api';
import { SERVER } from '../../lib/native';
import { codeInLink, recipeLink, shareBase } from '../../lib/share';
import { addCopy, copyOf } from '../../lib/sharedCopy';
import { cookBase, untilWords } from '../../lib/cook';
import { ingredientLine, mealPicture, minutesText, recipeText, stepGroups } from '../../lib/recipes';
import Problem from '../ui/Problem';
import { Loading, Skeleton, SkeletonLines } from '../ui/Skeleton';
import { Button } from '../ui/Button';
import { Input } from '../ui/Field';
import CookAlong from './CookAlong';
import s from './Recipes.module.css';

/** The page: its own scrolling column (the app's page doesn't scroll), as wide as a recipe opened in the app. */
function Page({ children }: { children: ReactNode }) {
	return (
		<div className={s.alongPage}>
			<main className={`${s.view} ${s.along}`}>{children}</main>
		</div>
	);
}

/**
 * A cooking link from before the codes (/cook/<household>/<secret>, main.tsx): it goes on to the recipe's
 * read-only link, where the code lets them cook along.
 */
export function OldCookLink({ household, secret }: { household: string; secret: string }) {
	const moved = useQuery({
		queryKey: ['cook-share', household, secret],
		queryFn: () => api.cookLinkShare(cookBase(household, secret)),
		retry: 1,
	});
	useEffect(() => {
		if (moved.data) location.replace(`/recipe/${household}/${moved.data.share.secret}`);
	}, [moved.data, household]);
	return (
		<Page>
			{moved.isError ? (
				<>
					<img src="/wordmark.svg" alt="Sprig" className={s.alongMark} />
					<Problem
						kind="page"
						message={problemText(moved.error, 'This cooking link has ended. Ask for a new one.')}
						onRetry={() => void moved.refetch()}
					/>
				</>
			) : (
				<Loading label="Opening the recipe">
					<Skeleton height="12rem" />
					<SkeletonLines count={6} />
				</Loading>
			)}
		</Page>
	);
}

/**
 * A recipe's read-only link (/recipe/<household>/<secret>, main.tsx; server/recipeShare.ts): anyone with
 * it, signed in or not, reads the recipe, its main photo and each step's photos, saves it as text or
 * prints it. Have a code? asks for the code of the cooking going on (filled in when the
 * link was sent with it); the right code opens the cooking (CookAlong), whose own time applies from then.
 */
export default function SharedRecipe({ household, secret }: { household: string; secret: string }) {
	const base = shareBase(household, secret);
	const shared = useQuery({ queryKey: ['share', base], queryFn: () => api.sharedRecipe(base), retry: 1 });
	// Sent with the code: the box is open, filled in.
	const [code, setCode] = useState(codeInLink());
	const [asking, setAsking] = useState(code !== '');
	const [joining, setJoining] = useState(false);
	const [problem, setProblem] = useState<string | null>(null);
	// The code was right: the cooking's own secret.
	const [cook, setCook] = useState<string | null>(null);
	// Who's opened it: signed in to Sprig here (a grown-up of another family), it can be added to theirs.
	const me = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, retry: false });
	const [adding, setAdding] = useState<'no' | 'adding' | 'added' | 'added-no-photos'>('no');
	const [addProblem, setAddProblem] = useState<string | null>(null);
	// Not signed in here: how to add it from the Sprig app (paste the link in ＋ Recipe).
	const [howTo, setHowTo] = useState(false);
	const [copied, setCopied] = useState(false);

	if (cook) return <CookAlong household={household} secret={cook} />;
	if (shared.isPending)
		return (
			<Page>
				<Loading label="Opening the recipe">
					<Skeleton height="12rem" />
					<SkeletonLines count={6} />
				</Loading>
			</Page>
		);
	if (shared.isError || !shared.data)
		return (
			<Page>
				<img src="/wordmark.svg" alt="Sprig" className={s.alongMark} />
				<Problem
					kind="page"
					message={problemText(shared.error, 'This recipe link has ended. Ask for a new one.')}
					onRetry={() => void shared.refetch()}
				/>
			</Page>
		);

	const { recipe, until } = shared.data;
	const picture = (url: string) => `${SERVER}${base}/${url}`;
	const groups = [...new Set(recipe.ingredients.map((i) => i.group))];

	function saveText() {
		const file = new Blob([recipeText(recipe)], { type: 'text/plain;charset=utf-8' });
		const a = document.createElement('a');
		a.href = URL.createObjectURL(file);
		a.download = `${recipe.title.replace(/[\\/:*?"<>|]+/g, '').trim() || 'Recipe'}.txt`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1_000);
	}

	const viewer = me.data?.signedIn ? me.data : null;
	const theirs = !!viewer?.household && viewer.household.id === household;
	const canAdd = !!viewer && viewer.role === 'guardian' && !theirs;

	async function addToMine() {
		setAdding('adding');
		setAddProblem(null);
		try {
			const { photos } = await addCopy(await copyOf(household, secret, shared.data));
			setAdding(photos ? 'added' : 'added-no-photos');
		} catch (e) {
			setAdding('no');
			setAddProblem(problemText(e, 'It couldn’t be added. Try again.'));
		}
	}

	async function copyLink() {
		try {
			await navigator.clipboard.writeText(recipeLink(household, secret));
			setCopied(true);
		} catch {
			setCopied(false);
		}
	}

	async function join() {
		const digits = code.replace(/\D/g, '');
		if (digits.length !== 6) {
			setProblem('The code is six numbers.');
			return;
		}
		setJoining(true);
		setProblem(null);
		try {
			setCook((await api.joinShared(base, digits)).cook);
		} catch (e) {
			setProblem(problemText(e, 'That code didn’t work. Try again.'));
		} finally {
			setJoining(false);
		}
	}

	return (
		<Page>
			<header className={s.alongHead}>
				<img src="/wordmark.svg" alt="Sprig" className={s.alongMark} />
				<span className={`${s.hint} ${s.noPrint}`}>
					{theirs ? 'Your link' : 'Shared with you'} · until {untilWords(until)}
				</span>
			</header>
			<h1 className={s.alongTitle}>{recipe.title}</h1>

			{/* The top, as in the app: its photo, and what to know. */}
			<div className={s.top}>
				{recipe.coverUrl ? (
					<img className={s.cover} src={picture(recipe.coverUrl)} alt="" />
				) : (
					<span className={`${s.cover} ${s.defaultPicture}`} aria-hidden="true">
						{mealPicture(recipe.meal)}
					</span>
				)}
				<div className={s.about}>
					{(!!recipe.totalMinutes || recipe.servings !== null) && (
						<div className={s.meta}>
							{!!recipe.totalMinutes && <span>⏱ {minutesText(recipe.totalMinutes)}</span>}
							{!!recipe.activeMinutes && recipe.activeMinutes !== recipe.totalMinutes && (
								<span>{minutesText(recipe.activeMinutes)} hands-on</span>
							)}
							{recipe.servings !== null && <span>Serves {recipe.servings}</span>}
						</div>
					)}
					{/* Into your own family's recipes: straight in when signed in here, or from the app by its link. */}
					{canAdd && adding !== 'added' && adding !== 'added-no-photos' && (
						<Button
							variant="primary"
							icon="＋"
							className={`${s.addMine} ${s.noPrint}`}
							disabled={adding === 'adding'}
							onClick={() => void addToMine()}
						>
							{adding === 'adding' ? 'Adding…' : 'Add to my recipes'}
						</Button>
					)}
					{(adding === 'added' || adding === 'added-no-photos') && (
						<p className={`${s.added} ${s.noPrint}`} role="status">
							✓ Added to your recipes
							{adding === 'added-no-photos' && ' (its step photos didn’t fit)'}. <a href="/#recipes">Open Sprig</a>
						</p>
					)}
					{addProblem && <Problem message={addProblem} />}
					{/* Your own link: nothing to add, so it says why, and what it does for whoever gets it. */}
					{theirs && (
						<p className={`${s.hint} ${s.noPrint}`}>
							This is your family’s recipe. Anyone you send this link to can add it to their own Sprig.
						</p>
					)}
					{me.isSuccess && !viewer && !howTo && (
						<Button variant="link" className={`${s.textLink} ${s.noPrint}`} onClick={() => setHowTo(true)}>
							Have Sprig? Add it to your recipes
						</Button>
					)}
					{howTo && (
						<div className={`${s.addHow} ${s.noPrint}`}>
							<p className={s.hint}>In the Sprig app, tap ＋ Recipe and paste this link. Its photos come too.</p>
							<Button icon={copied ? '✓' : '🔗'} onClick={() => void copyLink()}>
								{copied ? 'Link copied' : 'Copy the link'}
							</Button>
						</div>
					)}
					<div className={`${s.sharedActions} ${s.noPrint}`}>
						<Button icon="📝" onClick={saveText}>
							Save as text
						</Button>
						<Button icon="🖨" onClick={() => window.print()}>
							Print
						</Button>
					</div>
					{/* The code of the cooking going on, from whoever sent the link: a quiet ask, its box under it. */}
					{!asking && (
						<Button variant="link" className={`${s.textLink} ${s.noPrint}`} onClick={() => setAsking(true)}>
							Have a code?
						</Button>
					)}
					{asking && (
						<form
							className={`${s.alongName} ${s.noPrint}`}
							onSubmit={(e) => {
								e.preventDefault();
								void join();
							}}
						>
							<label htmlFor="cook-code">Cook-along code</label>
							<Input
								id="cook-code"
								value={code}
								inputMode="numeric"
								autoComplete="one-time-code"
								maxLength={7}
								placeholder="482 913"
								autoFocus={!code}
								onChange={(e) => setCode(e.target.value)}
							/>
							<p className={s.hint}>
								Ask whoever’s cooking for it: it’s on their screen once they start cooking together.
							</p>
							{problem && <Problem message={problem} />}
							{/* Changed their mind: Cancel folds it away again (Have a code? brings it back). */}
							<div className={s.codeButtons}>
								<Button
									onClick={() => {
										setAsking(false);
										setProblem(null);
									}}
								>
									Cancel
								</Button>
								<Button variant="primary" type="submit" disabled={joining || !code.trim()}>
									{joining ? 'Joining…' : 'Cook along'}
								</Button>
							</div>
						</form>
					)}
				</div>
			</div>

			<div className={s.sharedColumns}>
				{recipe.ingredients.length > 0 && (
					<section className={s.part} aria-label="Ingredients">
						<h2 className={s.sectionHead}>Ingredients</h2>
						{groups.map((g) => (
							<div key={g ?? ''} className={s.group}>
								{g && <h3>{g}</h3>}
								<ul className={s.sharedList}>
									{recipe.ingredients.map((i, n) => (i.group !== g ? null : <li key={n}>{ingredientLine(i)}</li>))}
								</ul>
							</div>
						))}
					</section>
				)}
				{recipe.steps.length > 0 && (
					<section className={s.part} aria-label="Steps">
						<h2 className={s.sectionHead}>Steps</h2>
						{stepGroups(recipe.steps, recipe.stepHeads).map((g) => (
							<div key={g.from} className={s.group}>
								{g.title && <h4>{g.title}</h4>}
								<ol className={s.steps}>
									{g.steps.map(({ step, n }) => (
										<li key={n}>
											<p className={s.step}>
												<span className={s.stepNumber}>{n + 1}</span>
												{step}
											</p>
											{recipe.images.some((i) => i.step === n) && (
												<div className={s.stepPhotos}>
													{recipe.images
														.filter((i) => i.step === n)
														.map((i) => (
															<img key={i.url} src={picture(i.url)} alt="" loading="lazy" />
														))}
												</div>
											)}
										</li>
									))}
								</ol>
							</div>
						))}
					</section>
				)}
			</div>
			{recipe.notes && (
				<section className={s.part} aria-label="Notes">
					<h2 className={s.sectionHead}>Notes</h2>
					<p className={s.notes}>{recipe.notes}</p>
				</section>
			)}
			{recipe.sourceUrl && (
				<a className={s.sourceLink} href={recipe.sourceUrl} target="_blank" rel="noreferrer">
					From {new URL(recipe.sourceUrl).hostname.replace(/^www\./, '')}
				</a>
			)}
		</Page>
	);
}
