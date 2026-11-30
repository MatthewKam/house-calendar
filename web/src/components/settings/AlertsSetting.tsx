import { isApp } from '../../lib/native';
import type { PushState, usePush } from '../../lib/usePush';
import s from './styles/Settings.module.css';
import { Button } from '../ui/Button';
import Switch from '../ui/Switch';
import { List, ListRow } from '../ui/ListRow';

/** The word beside Notifications in Settings while it's folded. */
export const ALERTS_NOTE: Record<PushState, string> = {
	loading: '',
	on: 'On',
	off: 'Off',
	'home-screen': 'Off',
	blocked: 'Blocked',
	unsupported: 'Not here',
	app: 'Soon',
};

/** Alerts on this device: a switch, or what to do first when it can't be turned on here. */
export default function AlertsSetting({ push }: { push: ReturnType<typeof usePush> }) {
	const { state, busy, error, tested, turnOn, turnOff, test } = push;
	return (
		<section className={s.bare}>
			{state === 'on' || state === 'off' ? (
				<List>
					<ListRow
						title="Alerts on this device"
						trailing={
							<Switch
								on={state === 'on'}
								disabled={busy}
								onChange={(on) => void (on ? turnOn() : turnOff())}
								label="Alerts on this device"
							/>
						}
					/>
				</List>
			) : null}
			{state !== 'loading' && <p className={s.hint}>{isApp && state === 'blocked' ? APP_BLOCKED : HINTS[state]}</p>}
			{state === 'on' && (
				<Button disabled={busy} onClick={() => void test()}>
					Send a test alert
				</Button>
			)}
			{tested && <p className={s.hint}>Sent. It should show on this device in a moment.</p>}
			{error && <p className={s.error}>{error}</p>}
		</section>
	);
}

const HINTS: Record<Exclude<PushState, 'loading'>, string> = {
	on: 'Reminders on your lists and tasks alert you here when they come due (at their time, or 8 AM for a day), and so does time to leave.',
	off: "Turn on to be alerted here when a reminder on your lists or tasks comes due, and when it's time to leave.",
	'home-screen':
		'On iPhone and iPad, alerts need Sprig on your Home Screen: tap Share, then Add to Home Screen, and open Sprig from there.',
	blocked:
		"Alerts are blocked for Sprig in this browser. Allow notifications for this site in the browser's settings, then come back.",
	unsupported: "This browser can't show alerts from Sprig. Try Sprig on your phone, added to the Home Screen.",
	app: "Alerts are coming to the Sprig app soon: when a reminder on your lists comes due, and when it's time to leave.",
};

/** In the app, the iPhone's own Settings decide. */
const APP_BLOCKED =
	"Alerts are off for Sprig on this iPhone. Turn them on in the iPhone's Settings → Notifications → Sprig, then come back.";
