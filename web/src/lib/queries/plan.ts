// The household's plan, Free or Premium (server/plans.ts): for grown-ups only.

import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useParent } from '../useParent';
import { useUploads } from './photos';
import {
	monthNearlyText,
	monthUsedText,
	NEARLY,
	SPACE_FULL_TEXT,
	SPACE_NEARLY,
	SPACE_NEARLY_TEXT,
} from '../../../../shared/limits.ts';

/**
 * Its plan and what's used of it, asked afresh each time it's shown. Null until it's known, while plans are
 * off, and on a device that isn't unlocked: nothing about plans shows then.
 */
export function usePlan() {
	const { parent } = useParent();
	const q = useQuery({ queryKey: ['plan'], queryFn: api.plan, staleTime: 0, enabled: parent });
	return (parent && q.data?.plan) || null;
}

/** Near a limit, or at it: what to say, and whether Premium has more of it. Null while it's fine. */
export interface LimitState {
	state: 'nearly' | 'used';
	text: string;
	premium: boolean;
}

/**
 * The month's Say it, flyers, recipes and dish ideas (shared/limits.ts): nearly used from 80%, then used.
 * Null while there's room, while plans are off, and on a locked device.
 */
export function useSmartLimit(): LimitState | null {
	const plan = usePlan();
	if (!plan) return null;
	const { used, limit } = plan.ai;
	const premium = plan.plan === 'free';
	if (used >= limit) return { state: 'used', text: monthUsedText(), premium };
	if (used >= limit * NEARLY) return { state: 'nearly', text: monthNearlyText(limit - used), premium };
	return null;
}

/** The family's photo space: nearly full from 90%, then full. Null while there's room, and on a locked device. */
export function useSpaceLimit(): LimitState | null {
	const { parent } = useParent();
	const space = useUploads().data;
	const premium = usePlan()?.plan === 'free';
	if (!parent || !space || !space.limit) return null;
	if (space.used >= space.limit) return { state: 'used', text: SPACE_FULL_TEXT, premium };
	if (space.used >= space.limit * SPACE_NEARLY) return { state: 'nearly', text: SPACE_NEARLY_TEXT, premium };
	return null;
}
