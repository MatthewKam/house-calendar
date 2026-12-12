import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CookTimer } from '../../../../shared/cook.ts';
import {
	addMinute,
	clock,
	lengthWords,
	pauseTimer,
	restartTimer,
	resumeTimer,
	ringKey,
	timerDone,
	timerLeft,
} from '../../lib/cook';
import s from './Recipes.module.css';
import { Button } from '../ui/Button';
import { Chip } from '../ui/Chip';
import { Input } from '../ui/Field';
import Sheet from '../ui/Sheet';
import sheet from '../ui/styles/Sheet.module.css';

/** How often a done timer rings again until it's stopped, and when it gives up (its card stays). */
const RING_EVERY = 2_500;
const RING_FOR = 5 * 60_000;

/** Quick picks for a timer, in minutes. */
const QUICK = [0.5, 1, 3, 5, 10, 15, 20, 30];

/** Three soft beeps, and a buzz on a phone: a timer's done. */
function chime() {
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
 * Cooking: how long it's been since Start cooking, counting up, and timers set along the way ("cook 5
 * min"): quick picks or any minutes and seconds, several at once, each ringing when it's done, each
 * with what it's for if that's said ("Soup"), ringing over and over with a big card until it's
 * stopped. A timer can be paused and gone on with, given a minute more, or started again. The timers are the cook's (kept by whoever shows this), so cooking together
 * can show them to the others.
 */
export default function CookingBar({
	startedAt,
	timers,
	onTimers,
	onDone,
	doneLabel = 'Done cooking',
}: {
	startedAt: number;
	timers: CookTimer[];
	onTimers: (timers: CookTimer[]) => void;
	onDone: () => void;
	doneLabel?: string;
}) {
	const [now, setNow] = useState(Date.now());
	const [picking, setPicking] = useState(false);
	const [typedMin, setTypedMin] = useState('');
	const [typedSec, setTypedSec] = useState('');
	const typed = Number(typedMin || 0) + Math.min(59, Number(typedSec || 0)) / 60;
	const [name, setName] = useState('');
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
		const again = setInterval(chime, RING_EVERY);
		const quiet = setTimeout(() => clearInterval(again), RING_FOR);
		return () => {
			clearInterval(again);
			clearTimeout(quiet);
		};
	}, [sounding]);
	const hush = () => setRinging([]);

	const start = (minutes: number) => {
		if (!(minutes > 0)) return;
		const label = name.trim().replace(/\s+/g, ' ').slice(0, 40);
		const at = Date.now();
		setNow(at);
		onTimers([...timers, { id: at, minutes, endsAt: at + minutes * 60_000, name: label || null }]);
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

	return (
		<div className={s.cooking} role="group" aria-label="Cooking">
			<div className={s.cookingRow}>
				<span className={s.elapsed} aria-label={`Cooking for ${clock(now - startedAt)}`}>
					⏱ {clock(now - startedAt)}
				</span>
				<Button icon="＋" size="sm" aria-expanded={picking} onClick={() => setPicking(!picking)}>
					Set a timer
				</Button>
				<Button variant="primary" size="sm" className={s.doneCooking} onClick={onDone}>
					{doneLabel}
				</Button>
			</div>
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
			{timers.length > 0 && (
				<ul className={s.timers}>
					{timers.map((t) => {
						const over = timerDone(t, now);
						const paused = t.pausedLeft != null;
						return (
							<li key={t.id} className={`${s.timer} ${over ? s.timerRang : ''}`}>
								<div className={s.timerTop}>
									<span className={s.timerWhat}>{t.name ?? `${lengthWords(t.minutes)} timer`}</span>
									<b className={s.timerLeft}>
										{over ? 'Done!' : clock(timerLeft(t, now))}
										{paused && <span className={s.timerPaused}> paused</span>}
									</b>
									<button
										type="button"
										className={s.timerClose}
										aria-label={over ? 'Put the timer away' : 'Stop the timer'}
										onClick={() => onTimers(timers.filter((x) => x.id !== t.id))}
									>
										×
									</button>
								</div>
								<div className={s.timerActs}>
									{!over && (
										<Button
											size="sm"
											icon={paused ? '▶' : '⏸'}
											onClick={() => change(t, paused ? resumeTimer : pauseTimer)}
										>
											{paused ? 'Go on' : 'Pause'}
										</Button>
									)}
									<Button size="sm" icon="＋" onClick={() => change(t, addMinute)}>
										1 min
									</Button>
									<Button size="sm" icon="↺" onClick={() => change(t, restartTimer)}>
										Restart
									</Button>
								</div>
							</li>
						);
					})}
				</ul>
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
