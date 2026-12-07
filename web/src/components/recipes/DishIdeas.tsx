import { useState } from 'react';
import SeePlans from '../settings/SeePlans';
import LimitNote from '../settings/LimitNote';
import { api, needsPremium, problemText } from '../../lib/api';
import { useStop } from '../../lib/useStop';
import { NEEDS_INTERNET, useOnline } from '../../lib/useOnline';
import { useSmartLimit, useWeather } from '../../lib/queries';
import { minutesText } from '../../lib/recipes';
import type { DishIdea, SurprisePick, Weather } from '../../lib/types';
import { useTempUnit, weatherIn } from '../../lib/units';
import { useWeatherHere } from '../../lib/useWeatherHere';
import { sky } from '../../lib/weather';
import Sheet from '../ui/Sheet';
import { Loading, Skeleton } from '../ui/Skeleton';
import Problem from '../ui/Problem';
import sheet from '../ui/styles/Sheet.module.css';
import s from './Recipes.module.css';
import { Button } from '../ui/Button';
import { Input, Select } from '../ui/Field';
import { CloseButton } from '../ui/CloseButton';

const TIMES = ['Up to 30 min', 'Up to 1 hr', 'Over 1 hr'];
/** Kinds to ask for, besides the ones the book has. */
const MORE_KINDS = [
	'soup',
	'pasta',
	'sheet pan',
	'slow cooker',
	'korean',
	'mexican',
	'italian',
	'thai',
	'japanese',
	'indian',
];

/** The weather as this device shows it (home, or here), in words for Surprise me: "Rain, feels like 48°F; …". */
function weatherWords(w: Weather, unit: 'F' | 'C') {
	const d = (n: number) => `${Math.round(n)}°${unit}`;
	return `${sky(w.code, w.isDay).label}, feels like ${d(w.feels)}; high ${d(w.high)}, low ${d(w.low)}; ${w.rainChance}% chance of rain today`;
}

/**
 * Out of ideas: a few dishes to try, picked for the family (their book and ratings, something new mixed in,
 * nobody's allergies), narrowed by time, kind or anything typed. Each one's Search for it opens a web
 * search; a recipe they like goes in the book with ＋ Recipe. More ideas brings a fresh set. Or Surprise
 * me: one dish for today's weather, from their book (to open) or new to them (to search for).
 */
export default function DishIdeas({
	kinds,
	kind: firstKind = '',
	onClose,
	onOpenRecipe,
}: {
	kinds: string[];
	/** A kind to start with (a themed day's). */
	kind?: string;
	onClose: () => void;
	onOpenRecipe: (id: string) => void;
}) {
	const stop = useStop();
	const [time, setTime] = useState('');
	const [kind, setKind] = useState(firstKind);
	const [ask, setAsk] = useState('');
	const [ideas, setIdeas] = useState<DishIdea[]>([]);
	const [seen, setSeen] = useState<string[]>([]);
	// Surprise me: the pick, and the ones picked already this time (so Again brings another).
	const [pick, setPick] = useState<SurprisePick | null>(null);
	const [picked, setPicked] = useState<string[]>([]);
	const [busy, setBusy] = useState<'ideas' | 'surprise' | null>(null);
	const online = useOnline();
	// The month's dish ideas, said before asking; once used, nothing is asked.
	const smart = useSmartLimit();
	const usedUp = smart?.state === 'used';
	const [problem, setProblem] = useState<{ text: string; retry: () => void; limit: boolean } | null>(null);
	const choices = [...new Set([...kinds, ...MORE_KINDS, ...(firstKind ? [firstKind] : [])])].sort();
	const weather = useWeather().data;
	const here = useWeatherHere();
	const [unit] = useTempUnit();

	/**
	 * The weather in words for Surprise me: Open-Meteo's only, as Apple's terms don't let its weather be
	 * passed on to AI. The one showing when it's Open-Meteo's, else asked for; none when Open-Meteo's down.
	 */
	async function surpriseWeather() {
		const w =
			weather?.source === 'open-meteo'
				? weather
				: await api.weather(here, true).then(
						(w) => weatherIn(w, unit),
						() => null,
					);
		return w ? weatherWords(w, unit) : null;
	}

	async function surprise() {
		const signal = stop();
		setBusy('surprise');
		setProblem(null);
		try {
			const { pick: next } = await api.surprise(
				{
					time: time || null,
					kind: kind || null,
					ask: ask.trim() || null,
					weather: await surpriseWeather(),
					seen: picked,
				},
				signal,
			);
			setPick(next);
			setIdeas([]);
			setPicked([...picked, next.name]);
		} catch (err) {
			if (signal.aborted) return;
			setProblem({
				text: problemText(err, "Couldn't pick one just now."),
				retry: () => void surprise(),
				limit: needsPremium(err),
			});
		} finally {
			if (!signal.aborted) setBusy(null);
		}
	}

	async function think(fresh: boolean) {
		const signal = stop();
		setBusy('ideas');
		setProblem(null);
		try {
			const shown = fresh ? [] : seen;
			const { ideas: next } = await api.dishIdeas(
				{
					time: time || null,
					kind: kind || null,
					ask: ask.trim() || null,
					seen: shown,
				},
				signal,
			);
			setIdeas(next);
			setPick(null);
			setSeen([...shown, ...next.map((i) => i.name)]);
		} catch (err) {
			if (signal.aborted) return;
			setProblem({
				text: problemText(err, "Couldn't think of any just now."),
				retry: () => void think(false),
				limit: needsPremium(err),
			});
		} finally {
			if (!signal.aborted) setBusy(null);
		}
	}

	return (
		<Sheet label="Dish ideas" onClose={onClose} className={s.ideasView}>
			<header className={sheet.head}>
				<h2 className={sheet.heading}>Dish ideas</h2>
				<CloseButton onClick={onClose} />
			</header>
			<form
				className={s.ideasAsk}
				onSubmit={(e) => {
					e.preventDefault();
					void think(true);
				}}
			>
				<Select
					className={s.ideasPick}
					aria-label="Time you have"
					value={time}
					onChange={(e) => setTime(e.target.value)}
				>
					<option value="">Any time</option>
					{TIMES.map((t) => (
						<option key={t} value={t}>
							{t}
						</option>
					))}
				</Select>
				<Select
					className={`${s.kind} ${s.ideasPick}`}
					aria-label="Kind"
					value={kind}
					onChange={(e) => setKind(e.target.value)}
				>
					<option value="">Any kind</option>
					{choices.map((k) => (
						<option key={k} value={k}>
							{k[0].toUpperCase() + k.slice(1)}
						</option>
					))}
				</Select>
				<Input
					className={s.ideasInput}
					placeholder="Anything else? (something with salmon)"
					aria-label="Anything else"
					value={ask}
					maxLength={200}
					onChange={(e) => setAsk(e.target.value)}
				/>
				<Button variant="primary" type="submit" disabled={busy !== null || !online || usedUp}>
					{ideas.length ? 'New ideas' : 'Show ideas'}
				</Button>
			</form>
			{/* Or just one, for the weather. */}
			<div className={s.surpriseRow}>
				<Button icon="🎲" disabled={busy !== null || !online || usedUp} onClick={() => void surprise()}>
					{pick ? 'Again' : 'Surprise me'}
				</Button>
				<span className={s.hint}>
					One pick for today
					{weather ? ` (${sky(weather.code, weather.isDay).icon} ${Math.round(weather.feels)}°)` : ''}, from your
					recipes or something new.
				</span>
			</div>

			{online && !problem && <LimitNote limit={smart} />}
			{!online ? (
				<Problem message={`Ideas: ${NEEDS_INTERNET}`} />
			) : (
				problem && (
					<Problem
						message={problem.text}
						onRetry={problem.limit ? undefined : problem.retry}
						action={problem.limit && <SeePlans />}
					/>
				)
			)}
			{busy === 'surprise' ? (
				<Loading label="Picking one" className={s.ideas}>
					<Skeleton height="9rem" />
				</Loading>
			) : busy === 'ideas' ? (
				<Loading label="Thinking of dishes" className={s.ideas}>
					{Array.from({ length: 6 }, (_, i) => (
						<Skeleton key={i} height="9rem" />
					))}
				</Loading>
			) : pick ? (
				<div className={`${s.idea} ${s.surprisePick}`} role="status">
					<span className={s.ideaEmoji} aria-hidden="true">
						{pick.emoji}
					</span>
					<span className={s.ideaText}>
						<span className={s.surpriseFrom}>{pick.recipeId ? '📖 From your recipes' : '✨ Something new'}</span>
						<b>{pick.name}</b>
						<span>{pick.about}</span>
						<span className={s.ideaWhy}>
							{[pick.minutes ? `~${minutesText(pick.minutes)}` : null, pick.why].filter(Boolean).join(' · ')}
						</span>
					</span>
					{pick.recipeId ? (
						<button type="button" className={s.ideaSearch} onClick={() => onOpenRecipe(pick.recipeId!)}>
							Open recipe
						</button>
					) : (
						<a
							className={s.ideaSearch}
							href={`https://www.google.com/search?q=${encodeURIComponent(`${pick.name} recipe`)}`}
							target="_blank"
							rel="noreferrer"
						>
							Search for it ↗
						</a>
					)}
				</div>
			) : (
				ideas.length > 0 && (
					<ul className={s.ideas}>
						{ideas.map((i) => (
							<li key={i.name} className={s.idea}>
								<span className={s.ideaEmoji} aria-hidden="true">
									{i.emoji}
								</span>
								<span className={s.ideaText}>
									<b>{i.name}</b>
									<span>{i.about}</span>
									<span className={s.ideaWhy}>
										{[i.minutes ? `~${minutesText(i.minutes)}` : null, i.why].filter(Boolean).join(' · ')}
									</span>
								</span>
								<a
									className={s.ideaSearch}
									href={`https://www.google.com/search?q=${encodeURIComponent(`${i.name} recipe`)}`}
									target="_blank"
									rel="noreferrer"
								>
									Search for it ↗
								</a>
							</li>
						))}
					</ul>
				)
			)}
			{!busy && ideas.length > 0 && (
				<div className={sheet.actions}>
					<p className={s.hint}>Found one you like? Add it with ＋ Recipe (its link or a screenshot).</p>
					<span className={sheet.spacer} />
					<Button disabled={usedUp} onClick={() => void think(false)}>
						More ideas
					</Button>
				</div>
			)}
		</Sheet>
	);
}
