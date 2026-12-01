// The household's plan, Free or Premium (server/plans.ts): for grown-ups only.

import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { useParent } from '../useParent';

/**
 * Its plan and what's used of it, asked afresh each time it's shown. Null until it's known, while plans are
 * off, and on a device that isn't unlocked: nothing about plans shows then.
 */
export function usePlan() {
	const { parent } = useParent();
	const q = useQuery({ queryKey: ['plan'], queryFn: api.plan, staleTime: 0, enabled: parent });
	return (parent && q.data?.plan) || null;
}
