import type { ReviewFilter } from './types';

/**
 * Serialises a ReviewFilter to and from URL search params, so the review session
 * lives in the address bar. Reloading the page, or sharing the URL with another
 * device on the LAN, resumes the same filter.
 */

export function filterToParams(filter: ReviewFilter): URLSearchParams {
	const params = new URLSearchParams();
	if (filter.type) params.set('type', filter.type);
	if (filter.takenAfter) params.set('after', filter.takenAfter);
	if (filter.takenBefore) params.set('before', filter.takenBefore);
	if (filter.order && filter.order !== 'asc') params.set('order', filter.order);
	if (filter.isFavorite !== undefined) params.set('fav', filter.isFavorite ? '1' : '0');
	if (filter.isNotInAlbum) params.set('noalbum', '1');
	if (filter.make) params.set('make', filter.make);
	if (filter.model) params.set('model', filter.model);
	if (filter.city) params.set('city', filter.city);
	if (filter.country) params.set('country', filter.country);
	if (filter.reviewDiscarded) params.set('audit', '1');
	return params;
}

export function paramsToFilter(params: URLSearchParams): ReviewFilter {
	const filter: ReviewFilter = {};

	const type = params.get('type');
	if (type === 'IMAGE' || type === 'VIDEO') filter.type = type;

	const after = params.get('after');
	if (after) filter.takenAfter = after;

	const before = params.get('before');
	if (before) filter.takenBefore = before;

	if (params.get('order') === 'desc') filter.order = 'desc';

	const fav = params.get('fav');
	if (fav === '1') filter.isFavorite = true;
	else if (fav === '0') filter.isFavorite = false;

	if (params.get('noalbum') === '1') filter.isNotInAlbum = true;

	for (const key of ['make', 'model', 'city', 'country'] as const) {
		const value = params.get(key);
		if (value) filter[key] = value;
	}

	if (params.get('audit') === '1') filter.reviewDiscarded = true;

	return filter;
}

/** Human-readable one-liner for the filter, shown in the review header. */
export function describeFilter(filter: ReviewFilter): string {
	const parts: string[] = [];

	if (filter.reviewDiscarded) parts.push('Discarded pile');
	else parts.push(filter.type === 'IMAGE' ? 'Photos' : filter.type === 'VIDEO' ? 'Videos' : 'All');

	const year = (value?: string) => value?.slice(0, 10);
	if (filter.takenAfter && filter.takenBefore) {
		parts.push(`${year(filter.takenAfter)} to ${year(filter.takenBefore)}`);
	} else if (filter.takenAfter) parts.push(`from ${year(filter.takenAfter)}`);
	else if (filter.takenBefore) parts.push(`up to ${year(filter.takenBefore)}`);

	if (filter.isFavorite === true) parts.push('favourites');
	if (filter.isFavorite === false) parts.push('non-favourites');
	if (filter.isNotInAlbum) parts.push('not in an album');
	if (filter.make) parts.push(filter.make);
	if (filter.model) parts.push(filter.model);
	if (filter.city) parts.push(filter.city);
	if (filter.country) parts.push(filter.country);
	if (filter.order === 'desc') parts.push('newest first');

	return parts.join(' · ');
}
