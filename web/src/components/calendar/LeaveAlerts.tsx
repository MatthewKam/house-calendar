import { useEffect, useRef, useState } from 'react';
import { useAlertActions, useAlerts } from '../../lib/queries';
import { timeLabel } from '../../lib/dates';
import SwipeAway from '../ui/SwipeAway';
import { ringInApp } from '../../lib/native';
import s from './styles/LeaveAlerts.module.css';

/** How long a swiped alert stays away before it flies back. */
const BOOMERANG_MS = 2 * 60_000;

/** An alert put aside on this device: made small, or swiped off to a side until a time. */
type Put = 'small' | { until: number; side: -1 | 1 };

/**
 * A soft chime: the iPhone app's own (heard on silent too, lib/native.ts ringInApp), else the page's two
 * notes. Browsers may block sound until someone has touched the page; that's fine.
 */
function chime() {
	void ringInApp().then((rang) => rang || pageChime());
}

function pageChime() {
	try {
		const ctx = new AudioContext();
		[660, 880].forEach((freq, i) => {
			const osc = ctx.createOscillator();
			const gain = ctx.createGain();
			osc.frequency.value = freq;
			gain.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.35);
			gain.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.35 + 0.03);
			gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.35 + 0.6);
			osc.connect(gain).connect(ctx.destination);
			osc.start(ctx.currentTime + i * 0.35);
			osc.stop(ctx.currentTime + i * 0.35 + 0.65);
		});
	} catch {
		// No sound available; the alert still shows.
	}
}

/** An alert in full; one that was swiped flies back in from the side it went. */
const fullClass = (p: Put | undefined) =>
	typeof p === 'object' ? `${s.full} ${p.side < 0 ? s.fromLeft : s.fromRight}` : s.full;

/**
 * Shows "time to leave" alerts when they're due, until someone taps I've left already (which clears it for
 * the whole family, and its phone alert). Swiping one sends it off like a boomerang: it flies back 2 minutes
 * later. That, and making it small (–), is only for this device, and only until it's time to go: then it's
 * back in full.
 */
export default function LeaveAlerts() {
	const alerts = useAlerts().data ?? [];
	const { dismiss } = useAlertActions();
	// Re-check every 15 seconds, so an alert appears within moments of its time.
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		const t = setInterval(() => setNow(Date.now()), 15_000);
		return () => clearInterval(t);
	}, []);
	const due = alerts.filter((a) => Date.parse(a.remindAt) <= now);

	// Chime (and vibrate) once for each alert that comes due.
	const chimed = useRef(new Set<string>());
	useEffect(() => {
		const fresh = due.filter((a) => !chimed.current.has(a.id));
		if (fresh.length) {
			chime();
			// And a buzz, on phones that can (Android; iPhones don't let web apps vibrate).
			navigator.vibrate?.([300, 150, 300, 150, 600]);
		}
		fresh.forEach((a) => chimed.current.add(a.id));
	}, [due]);

	const [put, setPut] = useState<Record<string, Put>>({});
	const isAway = (key: string) => {
		const p = put[key];
		return typeof p === 'object' && p.until > now;
	};
	const shown = due
		.map((a) => {
			const leaveNow = Date.parse(a.leaveAt) <= now;
			const key = `${a.id} ${leaveNow ? 'now' : 'soon'}`;
			const minutes = Math.max(1, Math.round((Date.parse(a.leaveAt) - now) / 60_000));
			return { a, leaveNow, key, minutes };
		})
		.filter(({ key }) => !isAway(key));
	if (shown.length === 0) return null;
	const set = (key: string, how: Put | null) =>
		setPut(({ [key]: _, ...rest }) => (how ? { ...rest, [key]: how } : rest));
	const throwIt = (key: string, side: -1 | 1) => {
		const until = Date.now() + BOOMERANG_MS;
		set(key, { until, side });
		// Back right on time, not at the next 15-second check (which does it if the phone was asleep).
		setTimeout(() => setNow(Date.now()), BOOMERANG_MS + 50);
	};
	return (
		<>
			{/* The car's only for an alert shown in full. */}
			{shown.some(({ key }) => put[key] !== 'small') && (
				<div className={s.zoom} aria-hidden="true">
					<span aria-hidden="true">🚗</span>
					<span className={s.dust}>💨</span>
				</div>
			)}
			<div className={s.stack} role="alert">
				{shown.map(({ a, leaveNow, key, minutes }) =>
					put[key] === 'small' ? (
						<SwipeAway key={`${key} small`} spin onAway={(side) => throwIt(key, side)}>
							<button
								type="button"
								className={s.small}
								aria-expanded={false}
								aria-label={`${leaveNow ? 'Time to leave' : `Leave in ${minutes} min`} for ${a.title}. Show this alert`}
								onClick={() => set(key, null)}
							>
								<span aria-hidden="true">🚗</span>
								<span>{leaveNow ? 'Now' : `${minutes} min`}</span>
							</button>
						</SwipeAway>
					) : (
						<SwipeAway key={key} className={fullClass(put[key])} spin onAway={(side) => throwIt(key, side)}>
							<div className={s.alert}>
								<div className={s.icon} aria-hidden="true">
									🚗
								</div>
								<div className={s.body}>
									<div className={s.title}>
										{leaveNow ? 'Time to leave' : `Leave in ${minutes} min`} for {a.title}
									</div>
									<div className={s.detail}>
										{a.driveMinutes} min drive, there 10 min before {timeLabel(a.arriveBy)} · leave by{' '}
										{timeLabel(a.leaveAt)}
									</div>
								</div>
								<button
									type="button"
									className={s.fold}
									aria-label="Make this alert small"
									onClick={() => set(key, 'small')}
								>
									–
								</button>
								<button className={s.ok} onClick={() => dismiss.mutate(a.id)}>
									I’ve left already
								</button>
							</div>
						</SwipeAway>
					),
				)}
			</div>
		</>
	);
}
