import { useEffect } from 'react';
import { api } from './api';
import type { OpenedPage } from '../../../shared/admin.ts';

/**
 * Tells the usage log a page opened (POST /api/opened), for the admin page's Most opened: the page's name,
 * counted per household per day, never who or what was on it. Null (signed out, the tour going page to
 * page by itself, kid view): nothing counted. A count that can't be sent is let go.
 */
export function useCountOpened(page: OpenedPage | null) {
	useEffect(() => {
		if (page) api.opened(page).catch(() => {});
	}, [page]);
}
