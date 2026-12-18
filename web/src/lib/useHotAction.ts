import { useEffect, useState } from 'react';
import { onHotAction } from './native';
import { NEEDS_INTERNET } from './useOnline';

/**
 * What a press and hold on Sprig's icon offers (ios/App/App/Info.plist has the same names), and the iPad's
 * Today widget besides (ios/App/Controls/TodayWidget.swift): an event, a recipe.
 */
export type HotAction = 'say' | 'snap' | 'task' | 'list' | 'event' | 'recipe';
const WORDS: Record<HotAction, string> = {
	say: 'Say it',
	snap: 'Snap it',
	task: 'Add a task',
	list: 'Add to a list',
	event: 'Add an event',
	recipe: 'Add a recipe',
};
const isHotAction = (a: string): a is HotAction => Object.hasOwn(WORDS, a);

export interface HotState {
	/** The family and who's signed in have loaded. */
	ready: boolean;
	/** Kid mode, or a kid's own device. */
	kid: boolean;
	parent: boolean;
	/** Whether Say it and Snap are on (Claude on the server), once it's known. */
	captureOn: boolean | 'loading' | 'offline';
	/** A sheet is open, perhaps half filled in (the PIN sheet doesn't count). */
	busy: boolean;
	/** The sheet it opens is the one that's open. */
	same?: boolean;
}
export type HotStep = { do: 'wait' | 'drop' | 'unlock' | 'run' | 'again' } | { do: 'say'; text: string };

/**
 * What to do with an action picked: the same rules as the + (a grown-up for all but the list), nothing on
 * a kid's screen, and never over a sheet someone may be filling in.
 */
export function hotStep(action: HotAction, s: HotState): HotStep {
	if (!s.ready) return { do: 'wait' };
	if (s.kid) return { do: 'drop' };
	if (s.same) return { do: 'again' };
	if (s.busy) return { do: 'say', text: `Close what's open first, then try ${WORDS[action]} again.` };
	const asksClaude = action === 'say' || action === 'snap';
	if (asksClaude && s.captureOn === 'offline') return { do: 'say', text: NEEDS_INTERNET };
	if (asksClaude && s.captureOn === 'loading') return { do: 'wait' };
	if (asksClaude && !s.captureOn) return { do: 'say', text: `${WORDS[action]} isn't on for this Sprig.` };
	if (action !== 'list' && !s.parent) return { do: 'unlock' };
	return { do: 'run' };
}

/** Told to the Say it sheet when it's picked again while open: it starts listening. */
export const SAY_AGAIN = 'sprig:say-again';

/** The action picked and not yet dealt with, and how to say it has been. */
export function useHotAction() {
	const [action, setAction] = useState<HotAction | null>(null);
	useEffect(() => onHotAction((a) => isHotAction(a) && setAction(a)), []);
	return [action, () => setAction(null)] as const;
}
