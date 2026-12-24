import type { CapacitorConfig } from '@capacitor/cli';

// The phone app (Capacitor): the built pages (web/dist) inside a native app, calling sprig-family.com
// (web/src/lib/native.ts). `npm run ios` builds them and opens Xcode.
const config: CapacitorConfig = {
	appId: 'com.sprigfamily.app',
	appName: 'Sprig',
	webDir: 'web/dist',
	ios: {
		// The pages leave room for the notch and home bar themselves (viewport-fit=cover).
		contentInset: 'never',
		// Behind the pages while they load: the light page color (app.css --bg), like the launch screen.
		backgroundColor: '#f6f5f2',
	},
	plugins: {
		// The launch screen stays until the first screen is ready (web/src/lib/splash.ts hides it), instead
		// of a blank page while the pages load.
		SplashScreen: { launchAutoHide: false, showSpinner: false },
		// An alert that comes while Sprig is open shows as a banner too, as it would with Sprig closed (and its icon number).
		PushNotifications: { presentationOptions: ['banner', 'list', 'sound', 'badge'] },
	},
};

export default config;
