import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CookTimer } from '../../../../shared/cook.ts';
import {
	addMinute,
	clock,
	flipTimer,
	cookedFor,
	pauseCook,
	resumeCook,
	runningTimers,
	type CookClock,
	lengthWords,
	pauseTimer,
	restartTimer,
	resumeTimer,
	ringKey,
	timerClock,
	timerDone,
	timerLeft,
} from '../../lib/cook';
import s from './Recipes.module.css';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { Input } from '../ui/Field';
import Sheet from '../ui/Sheet';
import Switch from '../ui/Switch';
import { quietTimerAlarms, ringInApp, timersAreAlarms } from '../../lib/native';
import sheet from '../ui/styles/Sheet.module.css';

/** How often a done timer rings again until it's stopped, and when it gives up (its card stays). */
const RING_EVERY = 2_500;
const RING_FOR = 5 * 60_000;

/** Quick picks for a timer, in minutes. */
const QUICK = [0.5, 1, 3, 5, 10, 15, 20, 30];

/**
 * Three soft beeps, and a buzz on a phone: a timer's done. The iPhone app plays them itself, so they're
 * heard on silent too (lib/native.ts ringInApp); elsewhere the page does.
 */
function chime() {
	void ringInApp().then((rang) => rang || pageChime());
}

function pageChime() {
	try {
		const audio = new AudioContext();
		[0, 0.35, 0.7].forEach((at) => {
			const tone = audio.createOscillator();
			const volume = audio.createGain();
			tone.frequency.value = 880;
			volume.gain.setValueAtTime(0.0001, audio.currentTime + at);
			volume.gain.exponentialRampToValueAtTime(0.25, audio.currentTime + at + 0.02);
			volume.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + at + 0.25);
			tone.connect(volume).connect(audio.destination);
			tone.start(audio.currentTime + at);
			tone.stop(audio.currentTime + at + 0.3);
		});
		setTimeout(() => void audio.close(), 1500);
	} catch {
		// No sound here: the timer still shows it's done.
	}
	navigator.vibrate?.([200, 100, 200]);
}

/**
 * Cooking: fixed along the bottom of the screen while cooking, so it's in reach however far down the
 * steps you are. How long it's been cooking, counting up, which Pause stops (asking whether the timers
 * stop too) and Resume goes on with; timers set along the way ("cook 5 min"): quick picks or any minutes
 * and seconds, several at once, each ringing when it's done, each with what it's for if that's said
 * ("Soup"), ringing over and over with a big card until it's stopped. A timer can be paused and gone on
 * with, given a minute more, or started again (tap it for those). And Done cooking. The clock and timers
 * are the cook's (kept by whoever shows this), so cooking together can show them to the others.
 */
export default function CookingBar({
	clock: cook,
	onClock,
	onDone,
	doneLabel = 'Done cooking',
	alarms,
}: {
	clock: CookClock;
	onClock: (c: CookClock) => void;
	/** With how long it cooked (ms), pauses left out. */
	onDone: (cookedMs: number) => void;
	doneLabel?: string;
	/** Whose timers are this phone's alarms too (lib/useTimerAlerts.ts: the recipe), to hush them with Stop. */
	alarms?: string;
}) {
	const { timers } = cook;
	const onTimers = (next: CookTimer[]) => onClock({ ...cook, timers: next });
	const [now, setNow] = useState(Date.now());
	const [picking, setPicking] = useState(false);
	const [typedMin, setTypedMin] = useState('');
	const [typedSec, setTypedSec] = useState('');
	const typed = Number(typedMin || 0) + Math.min(59, Number(typedSec || 0)) / 60;
	const [name, setName] = useState('');
	// New timers count up (the time gone by) rather than down; each can be switched while it runs.
	const [countUp, setCountUp] = useState(false);
	// Rings that have sounded here (a timer's id and when it ends), so each rings once, and one moved
	// (a minute more, restarted) rings again. Ones already done when they arrive (a day-long recipe
	// opened again) don't ring.
	const rang = useRef(new Set(timers.filter((t) => timerDone(t, Date.now())).map(ringKey)));

	useEffect(() => {
		const tick = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(tick);
	}, []);
	// Ringing now, until Stop (by ring, so one given a minute more or restarted stops by itself).
	const [ringing, setRinging] = useState<string[]>([]);
	// A timer reaching zero starts ringing, once.
	useEffect(() => {
		const due = timers.filter((t) => !rang.current.has(ringKey(t)) && timerDone(t, now));
		if (!due.length) return;
		due.forEach((t) => rang.current.add(ringKey(t)));
		setRinging((r) => [...r, ...due.map(ringKey)]);
	}, [now, timers]);
	const done = timers.filter((t) => ringing.includes(ringKey(t)) && timerDone(t, now));
	const sounding = done.length > 0;
	// The chime again and again while any is ringing: across the kitchen, three beeps are easy to miss.
	useEffect(() => {
		if (!sounding) return;
		chime();
		// Already ringing as the phone's own alarm: the chime once, not over it again and again.
		if (timersAreAlarms()) return;
		const again = setInterval(chime, RING_EVERY);
		const quiet = setTimeout(() => clearInterval(again), RING_FOR);
		return () => {
			clearInterval(again);
			clearTimeout(quiet);
		};
	}, [sounding]);
	const hush = () => {
		setRinging([]);
		if (alarms) void quietTimerAlarms(alarms);
	};

	const start = (minutes: number) => {
		if (!(minutes > 0)) return;
		const label = name.trim().replace(/\s+/g, ' ').slice(0, 40);
		const at = Date.now();
		setNow(at);
		onTimers([
			...timers,
			{ id: at, minutes, endsAt: at + minutes * 60_000, name: label || null, ...(countUp ? { up: true } : {}) },
		]);
		setPicking(false);
		setTypedMin('');
		setTypedSec('');
		setName('');
	};
	/** One timer changed, from the time it is now. */
	const change = (t: CookTimer, how: (t: CookTimer, now: number) => CookTimer) => {
		const at = Date.now();
		setNow(at);
		onTimers(timers.map((x) => (x.id === t.id ? how(x, at) : x)));
	};

	// Paused: asking whether the timers stop too (only when any is running).
	const [asking, setAsking] = useState(false);
	// The timer whose +1 min, Restart and Stop are open (tapped).
	const [open, setOpen] = useState<number | null>(null);
	// Two or more timers can be folded to one line (soonest first), for room to see the recipe.
	const [folded, setFolded] = useState(false);
	const many = timers.length >= 2;
	const soonest = [...timers].sort((a, b) => timerLeft(a, now) - timerLeft(b, now));
	const timerName = (t: CookTimer) => t.name ?? `${lengthWords(t.minutes)} timer`;
	const paused = cook.pausedAt !== null;
	const pause = (timersToo: boolean) => {
		const at = Date.now();
		setNow(at);
		setAsking(false);
		onClock(pauseCook(cook, at, timersToo));
	};
	const resume = () => {
		const at = Date.now();
		setNow(at);
		onClock(resumeCook(cook, at));
	};
	const cooked = cookedFor(cook, now);

	// Its height kept as --cook-dock on the page, so the recipe leaves room under its last step for it.
	const dock = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = dock.current;
		if (!el) return;
		const root = document.documentElement;
		const keep = () => root.style.setProperty('--cook-dock', `${el.offsetHeight}px`);
		keep();
		const watch = new ResizeObserver(keep);
		watch.observe(el);
		return () => {
			watch.disconnect();
			root.style.removeProperty('--cook-dock');
		};
	}, []);

	return (
		<div ref={dock} className={s.cooking} role="group" aria-label="Cooking">
			{many && (
				<button
					type="button"
					className={s.timersFold}
					aria-expanded={!folded}
					aria-label={folded ? `Show the ${timers.length} timers` : `Hide the ${timers.length} timers`}
					onClick={() => setFolded(!folded)}
				>
					<span className={s.timersSum}>
						{folded
							? soonest.map((t) => `${timerName(t)} ${timerDone(t, now) ? 'Done!' : timerClock(t, now)}`).join(' · ')
							: `${timers.length} timers`}
					</span>
					<span className={s.timersFoldWord}>{folded ? 'Show ⌄' : 'Hide ⌃'}</span>
				</button>
			)}
			{timers.length > 0 && !(many && folded) && (
				<ul className={s.timers}>
					{timers.map((t) => {
						const over = timerDone(t, now);
						const stopped = t.pausedLeft != null;
						const name = t.name ?? `${lengthWords(t.minutes)} timer`;
						return (
							<li key={t.id} className={`${s.timer} ${over ? s.timerRang : ''}`}>
								<div className={s.timerTop}>
									<button
										type="button"
										className={s.timerWhat}
										aria-expanded={open === t.id}
										onClick={() => setOpen(open === t.id ? null : t.id)}
									>
										{name}
									</button>
									{over ? (
										<b className={s.timerLeft}>Done!</b>
									) : (
										// Tapped: counts the other way (time left, or time gone by), running or paused.
										<button
											type="button"
											className={`${s.timerLeft} ${s.timerFlip}`}
											aria-label={`${name}: ${timerClock(t, now)} ${t.up ? 'so far' : 'left'}. Count ${t.up ? 'down' : 'up'} instead`}
											onClick={() => change(t, flipTimer)}
										>
											<span aria-hidden="true">{t.up ? '↑' : '↓'}</span> {timerClock(t, now)}
											<span className={s.timerPaused}>{stopped ? ' paused' : t.up ? ' so far' : ' left'}</span>
										</button>
									)}
									{!over && (
										<Button
											size="sm"
											aria-label={stopped ? `Resume ${name}` : `Pause ${name}`}
											onClick={() => change(t, stopped ? resumeTimer : pauseTimer)}
										>
											{stopped ? 'Resume' : 'Pause'}
										</Button>
									)}
								</div>
								{open === t.id && (
									<div className={s.timerActs}>
										<Button size="sm" icon="＋" onClick={() => change(t, addMinute)}>
											1 min
										</Button>
										<Button size="sm" icon="↺" onClick={() => change(t, restartTimer)}>
											Restart
										</Button>
										<Button
											size="sm"
											icon="×"
											onClick={() => {
												setOpen(null);
												onTimers(timers.filter((x) => x.id !== t.id));
											}}
										>
											{over ? 'Put away' : 'Stop'}
										</Button>
									</div>
								)}
							</li>
						);
					})}
				</ul>
			)}
			{picking && (
				<form
					className={s.timerPick}
					onSubmit={(e) => {
						e.preventDefault();
						start(typed);
					}}
				>
					<Input
						className={s.timerName}
						placeholder="For what? (soup)"
						aria-label="What the timer is for"
						maxLength={40}
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
					<label className={s.timerUp}>
						<Switch on={countUp} onChange={setCountUp} label="Count up" />
						Count up
					</label>
					{QUICK.map((m) => (
						<Chip key={m} onClick={() => start(m)}>
							{lengthWords(m)}
						</Chip>
					))}
					<span className={s.timerOwn}>
						<Input
							className={s.timerInput}
							inputMode="numeric"
							placeholder="Min"
							aria-label="Minutes"
							value={typedMin}
							onChange={(e) => setTypedMin(e.target.value.replace(/\D/g, '').slice(0, 4))}
						/>
						<Input
							className={s.timerInput}
							inputMode="numeric"
							placeholder="Sec"
							aria-label="Seconds"
							value={typedSec}
							onChange={(e) => setTypedSec(e.target.value.replace(/\D/g, '').slice(0, 2))}
						/>
						<Button size="sm" type="submit" disabled={!(typed > 0)}>
							Start
						</Button>
					</span>
				</form>
			)}
			<div className={s.cookingRow}>
				<span
					className={`${s.elapsed} ${paused ? s.elapsedPaused : ''}`}
					aria-label={`${paused ? 'Paused at' : 'Cooking for'} ${clock(cooked)}`}
				>
					⏱ {clock(cooked)}
				</span>
				<Button
					size="sm"
					onClick={() =>
						paused ? resume() : runningTimers(timers, Date.now()).length ? setAsking(true) : pause(false)
					}
				>
					{paused ? 'Resume' : 'Pause'}
				</Button>
				<Button icon="＋" size="sm" aria-expanded={picking} onClick={() => setPicking(!picking)}>
					Timer
				</Button>
				<Button variant="primary" size="sm" className={s.doneCooking} onClick={() => onDone(cooked)}>
					{doneLabel}
				</Button>
			</div>
			{asking &&
				createPortal(
					<Sheet label="Pause your timers too?" onClose={() => setAsking(false)} className={sheet.confirm}>
						<h2 className={sheet.heading}>Pause your timers too?</h2>
						<p className={sheet.body}>
							{new Intl.ListFormat('en', { type: 'conjunction' }).format(
								runningTimers(timers, now).map((t) => t.name ?? `${lengthWords(t.minutes)} timer`),
							)}{' '}
							{runningTimers(timers, now).length === 1 ? 'is' : 'are'} still going. Resume starts them again too.
						</p>
						<div className={sheet.actions}>
							<Button variant="primary" onClick={() => pause(true)} autoFocus>
								Pause timers too
							</Button>
							<Button onClick={() => pause(false)}>Keep them going</Button>
						</div>
					</Sheet>,
					document.body,
				)}
			{/* On the page itself, over everything: inside the recipe's sheet it would be cut to its size. */}
			{sounding &&
				createPortal(
					<Sheet label="Timer done" role="alertdialog" onClose={hush} className={`${sheet.confirm} ${s.alarm}`}>
						<span className={s.alarmBell} aria-hidden="true">
							⏰
						</span>
						<h2 className={s.alarmTitle}>
							{done.length === 1
								? `${done[0].name ?? `The ${lengthWords(done[0].minutes)} timer`} is done!`
								: `${done.length} timers are done!`}
						</h2>
						{done.length > 1 && (
							<p className={s.alarmNames}>{done.map((t) => t.name ?? `${lengthWords(t.minutes)} timer`).join(', ')}</p>
						)}
						<div className={s.alarmActs}>
							{done.length === 1 && (
								<Button size="lg" icon="＋" onClick={() => change(done[0], addMinute)}>
									1 min
								</Button>
							)}
							<Button size="lg" variant="primary" onClick={hush} autoFocus>
								Stop
							</Button>
						</div>
					</Sheet>,
					document.body,
				)}
		</div>
	);
}
