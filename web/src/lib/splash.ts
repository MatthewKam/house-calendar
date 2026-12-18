import { SplashScreen } from '@capacitor/splash-screen';
import { isApp } from './native';

// The phone app: iPhone's launch screen (the logo with its name) stays up until Sprig has something to
// show, instead of a blank page while the pages load (capacitor.config.ts: launchAutoHide off). On the
// web, nothing.

let hidden = false;

/** The first screen is ready: the launch screen fades away. Once; later calls do nothing. */
export function hideSplash() {
	if (!isApp || hidden) return;
	hidden = true;
	void SplashScreen.hide({ fadeOutDuration: 250 }).catch(() => {});
}

// Never stuck on it: gone after 8 seconds, whatever happens (a crash before the first screen, say).
if (isApp) setTimeout(hideSplash, 8000);
