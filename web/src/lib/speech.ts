import { appHasSpeech, appSpeech } from './native';

// Listening, for Say it: the iPhone app's own (Apple's, ios/App/App/Speech.swift), or else the browser's
// speech recognition where there is one (Chrome, Safari, and an app built before this). Either way Sprig
// gets only the words. Elsewhere, people type or use their keyboard's microphone.

/** Why it ended. */
export type Ended = 'stopped' | 'denied' | 'offline' | 'nothing' | 'interrupted' | 'unavailable';
export interface Listen {
	/** The microphone is on (until then it may be asking to use it). */
	onListening: () => void;
	/** Everything heard so far. */
	onText: (text: string) => void;
	/** Once, unless it was cancelled. */
	onEnd: (why: Ended) => void;
}
export interface Listening {
	/** Done talking: the last words still come, then onEnd. */
	stop(): void;
	/** Nothing more is wanted: no more calls. */
	cancel(): void;
}

/** What to tell them, when there's something to tell. */
export function endedText(why: Ended, heard: boolean, inApp: boolean): string | null {
	if (why === 'denied')
		return inApp
			? "Sprig can't hear you. In the iPhone's Settings, under Sprig, turn on Microphone and Speech Recognition. Or type."
			: "Sprig can't use the microphone. Allow it in your browser's settings, or type.";
	if (why === 'offline') return 'Listening needs the internet here. Try again when you’re connected, or type.';
	if (why === 'unavailable') return "Listening isn't working right now. Type, or use the 🎤 on your keyboard.";
	if (why === 'interrupted')
		return heard ? 'It stopped listening. Tap to carry on.' : 'It stopped listening. Tap to try again.';
	return heard ? null : "Didn't hear anything. Tap to try again.";
}

const join = (...parts: string[]) =>
	parts
		.map((p) => p.trim())
		.filter(Boolean)
		.join(' ');

/**
 * Joins what Apple hears. After a pause its text starts again from nothing (on the device) or carries on
 * with everything so far (Apple's own); both come out as one text.
 */
export function joiner() {
	let kept = '';
	let last = '';
	let paused = false;
	return (text: string, pause: boolean) => {
		// The end of a listen can come with nothing in it.
		if (!text.trim()) return join(kept, last);
		const letters = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
		if (paused && !letters(text).startsWith(letters(last))) kept = join(kept, last);
		last = text;
		paused = pause;
		return join(kept, last);
	};
}

type Recognition = {
	continuous: boolean;
	interimResults: boolean;
	lang: string;
	onstart: (() => void) | null;
	onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
	onend: (() => void) | null;
	onerror: ((e: { error?: string }) => void) | null;
	start(): void;
	stop(): void;
	abort(): void;
};
type Browser = { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
const browserSpeech = () => {
	const w = globalThis as unknown as Browser;
	return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

/** Whether there's anything to listen with. */
export const canListen = () => appHasSpeech() || !!browserSpeech();
/** Whether it may start by itself: a browser only listens from a tap on the page. */
export const listensByItself = appHasSpeech;

/** A browser's error, as why it ended. */
const WHY: Record<string, Ended> = {
	'not-allowed': 'denied',
	'service-not-allowed': 'denied',
	'audio-capture': 'denied',
	network: 'offline',
	'no-speech': 'nothing',
	aborted: 'interrupted',
};

function browserListen(to: Listen): Listening {
	let over = false;
	let stopped = false;
	let why: Ended | null = null;
	const r = new (browserSpeech()!)();
	const end = (w: Ended) => {
		if (over) return;
		over = true;
		document.removeEventListener('visibilitychange', hidden);
		to.onEnd(w);
	};
	// Gone from the page: the microphone is let go.
	const hidden = () => {
		if (document.visibilityState !== 'hidden') return;
		r.abort();
		end('interrupted');
	};
	document.addEventListener('visibilitychange', hidden);
	r.continuous = true;
	r.interimResults = true;
	r.lang = navigator.language;
	r.onstart = () => !over && to.onListening();
	r.onresult = (e) => !over && to.onText(Array.from(e.results, (x) => x[0].transcript).join(''));
	r.onerror = (e) => (why = stopped ? 'stopped' : (WHY[e.error ?? ''] ?? 'unavailable'));
	r.onend = () => end(why ?? 'stopped');
	try {
		r.start();
	} catch {
		// After this returns, as every other end comes.
		setTimeout(() => end('unavailable'));
	}
	return {
		stop() {
			stopped = true;
			r.stop();
		},
		cancel() {
			over = true;
			document.removeEventListener('visibilitychange', hidden);
			r.abort();
		},
	};
}

let nextId = Date.now() % 1_000_000_000;
function appListen(to: Listen): Listening {
	const id = ++nextId;
	const joined = joiner();
	let over = false;
	const finish = () => {
		over = true;
		unhear();
	};
	const unhear = appSpeech.hear({
		listening: (e) => e.id === id && !over && to.onListening(),
		heard: (e) => e.id === id && !over && to.onText(joined(e.text, e.pause)),
		ended: (e) => {
			if (e.id !== id || over) return;
			finish();
			to.onEnd(e.why === 'unavailable' && !navigator.onLine ? 'offline' : (e.why as Ended));
		},
	});
	appSpeech.start(id, navigator.language).catch(() => {
		if (over) return;
		finish();
		to.onEnd('unavailable');
	});
	return {
		stop: () => appSpeech.stop(id),
		cancel() {
			finish();
			appSpeech.cancel(id);
		},
	};
}

/** Starts listening (canListen first). */
export const listen = (to: Listen): Listening => (appHasSpeech() ? appListen(to) : browserListen(to));
