import { searchMetadata, searchStatistics } from './immich';
import { decidedIdsAmong, getStats } from './decisions';
import { getReviewTags } from './tags';
import type {
	FilterProgress,
	ImmichAsset,
	MetadataSearch,
	QueueItem,
	ReviewFilter
} from '$lib/types';

/**
 * Builds the un-reviewed queue.
 *
 * Immich's search exposes `tagIds` as a positive filter only — there is no
 * "assets NOT tagged X" predicate — so the un-reviewed set cannot be expressed
 * as one query. We page through the filter server-side and subtract the IDs the
 * local index says are already decided.
 *
 * Paging state lives with the client (it passes `nextPage` back), which keeps
 * this module stateless and means a server restart mid-session is harmless.
 */

/** Assets fetched from Immich per page. */
const PAGE_SIZE = 100;

/** Minimum undecided cards to gather before returning. */
const DEFAULT_WANT = 30;

/**
 * Cap on Immich round-trips per request, so a long stretch of already-reviewed
 * assets returns "nothing here, ask again" instead of hanging.
 */
const MAX_PAGES_PER_REQUEST = 12;

/**
 * Turns Immich's asset duration into seconds.
 *
 * Immich has shipped two shapes for this field and both are still in the wild:
 * an integer of milliseconds (what the current spec documents, `null` for
 * static images) and a "H:MM:SS.mmm" string (older releases). Accept either,
 * and refuse to throw on anything else — a single odd asset must not 500 the
 * whole queue and leave the reviewer staring at nothing.
 */
function parseDuration(duration: string | number | null | undefined): number | null {
	if (duration === null || duration === undefined) return null;

	if (typeof duration === 'number') {
		if (!Number.isFinite(duration) || duration <= 0) return null;
		return duration / 1000;
	}

	if (typeof duration !== 'string') return null;

	const parts = duration.split(':').map(Number);
	if (parts.some(Number.isNaN)) return null;

	let seconds = 0;
	for (const part of parts) seconds = seconds * 60 + part;
	return seconds > 0 ? seconds : null;
}

function describeCamera(asset: ImmichAsset): string | null {
	const make = asset.exifInfo?.make?.trim();
	const model = asset.exifInfo?.model?.trim();
	if (!make && !model) return null;
	// Models are usually prefixed with the make already ("Apple iPhone 13").
	if (make && model?.toLowerCase().startsWith(make.toLowerCase())) return model;
	return [make, model].filter(Boolean).join(' ');
}

function describePlace(asset: ImmichAsset): string | null {
	const { city, country } = asset.exifInfo ?? {};
	const parts = [city, country].filter((part): part is string => Boolean(part?.trim()));
	return parts.length > 0 ? parts.join(', ') : null;
}

function toQueueItem(asset: ImmichAsset): QueueItem {
	return {
		id: asset.id,
		type: asset.type,
		fileName: asset.originalFileName,
		takenAt: asset.localDateTime || asset.fileCreatedAt,
		width: asset.width ?? null,
		height: asset.height ?? null,
		durationSeconds: parseDuration(asset.duration),
		isFavorite: asset.isFavorite,
		camera: describeCamera(asset),
		place: describePlace(asset),
		sizeBytes: asset.exifInfo?.fileSizeInByte ?? null
	};
}

/** Maps the app's filter onto Immich's MetadataSearchDto. */
export async function buildSearch(filter: ReviewFilter): Promise<MetadataSearch> {
	const search: MetadataSearch = {
		// Oldest first by default: reviewing chronologically is far less
		// disorienting than jumping around the library.
		order: filter.order ?? 'asc',
		size: PAGE_SIZE,
		withExif: true,
		// Only assets actually in the timeline; archived, hidden and locked assets
		// have already been dealt with in some way.
		visibility: 'timeline',
		withDeleted: false
	};

	if (filter.type) search.type = filter.type;
	if (filter.takenAfter) search.takenAfter = filter.takenAfter;
	if (filter.takenBefore) search.takenBefore = filter.takenBefore;
	if (filter.isFavorite !== undefined) search.isFavorite = filter.isFavorite;
	if (filter.isNotInAlbum !== undefined) search.isNotInAlbum = filter.isNotInAlbum;
	if (filter.albumIds?.length) search.albumIds = filter.albumIds;
	if (filter.personIds?.length) search.personIds = filter.personIds;
	if (filter.make) search.make = filter.make;
	if (filter.model) search.model = filter.model;
	if (filter.city) search.city = filter.city;
	if (filter.country) search.country = filter.country;

	// Audit mode: walk the discarded pile instead of the un-reviewed one.
	if (filter.reviewDiscarded) {
		const tags = await getReviewTags();
		search.tagIds = [tags.discard.id];
	}

	return search;
}

export interface QueueBatch {
	items: QueueItem[];
	/** Page to request next, or null when the filter is exhausted. */
	nextPage: number | null;
	/** Local decision counts, across every filter. */
	decided: number;
	/** Assets skipped this request because they were already decided. */
	skipped: number;
}

/**
 * Gathers undecided assets, walking Immich pages until it has at least `want` of
 * them.
 *
 * `want` is a floor, not a cap: every asset pulled from a page is returned, so
 * `nextPage` can always be the next unfetched page. Trimming the tail and
 * re-fetching that page instead would mean either handing back duplicates or
 * tracking a sub-page offset, and getting that wrong loops forever.
 */
export async function getQueueBatch(
	filter: ReviewFilter,
	page = 1,
	want = DEFAULT_WANT,
	signal?: AbortSignal
): Promise<QueueBatch> {
	const search = await buildSearch(filter);
	const items: QueueItem[] = [];
	let currentPage = Math.max(1, page);
	let skipped = 0;
	let exhausted = false;

	for (let fetched = 0; fetched < MAX_PAGES_PER_REQUEST; fetched += 1) {
		const assets = await searchMetadata({ ...search, page: currentPage }, signal);

		// Deliberately NOT reading `assets.total`: see getFilterProgress below.
		if (assets.items.length === 0) {
			exhausted = true;
			break;
		}

		// In audit mode the discarded assets ARE the queue, so do not subtract them.
		if (filter.reviewDiscarded) {
			for (const asset of assets.items) items.push(toQueueItem(asset));
		} else {
			const decided = decidedIdsAmong(assets.items.map((asset) => asset.id));
			for (const asset of assets.items) {
				if (decided.has(asset.id)) skipped += 1;
				else items.push(toQueueItem(asset));
			}
		}

		const hasNextPage = assets.nextPage !== null && assets.nextPage !== undefined;
		currentPage += 1;

		if (!hasNextPage) {
			exhausted = true;
			break;
		}
		if (items.length >= want) break;
	}

	return {
		items,
		nextPage: exhausted ? null : currentPage,
		decided: getStats().total,
		skipped
	};
}

/**
 * How much of a filter is left to review.
 *
 * These counts come from `POST /search/statistics`, NOT from the search results.
 * Real Immich returns `SearchAssetResponseDto.total` equal to the number of items
 * in the page, even though the spec describes it as "Total number of matching
 * assets" — a 100-asset page reports `total: 100` whether the library holds 218
 * matches or 55,000. Verified against a real server; the field is unusable.
 *
 * `reviewed` is exact rather than derived from the local index, because the index
 * counts decisions across every filter and cannot say which of them match this
 * one.
 */
export async function getFilterProgress(filter: ReviewFilter): Promise<FilterProgress> {
	const search = await buildSearch(filter);
	// StatisticsSearchDto has no size/page/order/withExif. Immich ignores unknown
	// fields rather than rejecting them, but there is no reason to send noise.
	const { size, page, order, withExif, ...base } = search;

	// Audit mode already narrows to the discard tag, and `tagIds` is an AND, so
	// asking how many of those are tagged Keep would be meaningless.
	if (filter.reviewDiscarded) {
		const { total } = await searchStatistics(base);
		return { total, kept: 0, discarded: 0, reviewed: 0, remaining: total };
	}

	const tags = await getReviewTags();
	const [all, kept, discarded] = await Promise.all([
		searchStatistics(base),
		searchStatistics({ ...base, tagIds: [tags.keep.id] }),
		searchStatistics({ ...base, tagIds: [tags.discard.id] })
	]);

	const reviewed = kept.total + discarded.total;
	return {
		total: all.total,
		kept: kept.total,
		discarded: discarded.total,
		reviewed,
		remaining: Math.max(0, all.total - reviewed)
	};
}
