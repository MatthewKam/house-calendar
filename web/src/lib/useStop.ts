import { useEffect, useRef } from 'react';

/**
 * For asking Claude: gives each ask a signal that goes off when the sheet closes or another ask starts, so
 * the server stops too (an answer no one will see still costs).
 */
export function useStop() {
	const now = useRef<AbortController | null>(null);
	useEffect(() => () => now.current?.abort(), []);
	return () => {
		now.current?.abort();
		now.current = new AbortController();
		return now.current.signal;
	};
}
