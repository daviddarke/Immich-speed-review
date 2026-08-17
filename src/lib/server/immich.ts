import { getConfig, immichApiBase } from './config';
import type {
	ImmichAsset,
	ImmichSearchAssets,
	ImmichSearchResponse,
	ImmichTag,
	MetadataSearch
} from '$lib/types';

/**
 * Thin typed wrapper over the Immich REST API.
 *
 * Every call in this file runs server-side only, which is what keeps
 * IMMICH_API_KEY out of the browser. Nothing here imports from $lib outside of
 * types, so it stays trivially testable.
 */

export class ImmichError extends Error {
	constructor(
		readonly status: number,
		readonly method: string,
		readonly path: string,
		readonly body: string
	) {
		super(`Immich ${method} ${path} failed: ${status} ${body.slice(0, 300)}`);
		this.name = 'ImmichError';
	}
}

interface CallOptions {
	method?: string;
	body?: unknown;
	/** Abort the request after this many ms. */
	timeoutMs?: number;
	signal?: AbortSignal;
}

async function call<T>(path: string, opts: CallOptions = {}): Promise<T> {
	const { method = 'GET', body, timeoutMs = 30_000 } = opts;
	const response = await rawFetch(path, { method, body, timeoutMs, signal: opts.signal });

	if (response.status === 204) return undefined as T;
	return (await response.json()) as T;
}

/**
 * Performs the fetch and throws on non-2xx, but hands back the raw Response so
 * media routes can stream the body instead of buffering it.
 */
export async function rawFetch(
	path: string,
	opts: CallOptions & { headers?: Record<string, string> } = {}
): Promise<Response> {
	const { method = 'GET', body, timeoutMs = 30_000 } = opts;

	// Compose the caller's signal (if any) with our own timeout.
	const timeout = AbortSignal.timeout(timeoutMs);
	const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

	const headers: Record<string, string> = {
		'x-api-key': getConfig().immichApiKey,
		accept: 'application/json',
		...opts.headers
	};
	if (body !== undefined) headers['content-type'] = 'application/json';

	let response: Response;
	try {
		response = await fetch(`${immichApiBase()}${path}`, {
			method,
			headers,
			body: body === undefined ? undefined : JSON.stringify(body),
			signal
		});
	} catch (cause) {
		// Turn DNS/refused/timeout into something with the URL attached, since
		// "fetch failed" on its own is useless when debugging a container.
		throw new ImmichError(0, method, path, `network error: ${(cause as Error).message}`);
	}

	if (!response.ok) {
		throw new ImmichError(response.status, method, path, await response.text().catch(() => ''));
	}
	return response;
}

/* -------------------------------------------------------------------------- */
/* Identity                                                                   */
/* -------------------------------------------------------------------------- */

export interface ImmichUser {
	id: string;
	email: string;
	name: string;
}

export function getMe(): Promise<ImmichUser> {
	return call<ImmichUser>('/users/me');
}

/* -------------------------------------------------------------------------- */
/* Tags                                                                       */
/* -------------------------------------------------------------------------- */

export function getAllTags(): Promise<ImmichTag[]> {
	return call<ImmichTag[]>('/tags');
}

/**
 * Idempotently creates tags by full path. "Review/Keep" also creates the
 * "Review" parent. Returns every tag touched, so the caller can read back IDs.
 */
export function upsertTags(names: string[]): Promise<ImmichTag[]> {
	return call<ImmichTag[]>('/tags', { method: 'PUT', body: { tags: names } });
}

export interface BulkIdResult {
	id: string;
	success: boolean;
	error?: string;
	errorMessage?: string;
}

/** Applies one tag to many assets. Idempotent, so retries are safe. */
export function tagAssets(tagId: string, assetIds: string[]): Promise<BulkIdResult[]> {
	return call<BulkIdResult[]>(`/tags/${tagId}/assets`, {
		method: 'PUT',
		body: { ids: assetIds }
	});
}

/** Removes one tag from many assets. Used by undo. */
export function untagAssets(tagId: string, assetIds: string[]): Promise<BulkIdResult[]> {
	return call<BulkIdResult[]>(`/tags/${tagId}/assets`, {
		method: 'DELETE',
		body: { ids: assetIds }
	});
}

/* -------------------------------------------------------------------------- */
/* Search                                                                     */
/* -------------------------------------------------------------------------- */

/** Immich caps `size` at 1000. */
export const MAX_SEARCH_SIZE = 1000;

export async function searchMetadata(
	search: MetadataSearch,
	signal?: AbortSignal
): Promise<ImmichSearchAssets> {
	const response = await call<ImmichSearchResponse>('/search/metadata', {
		method: 'POST',
		body: search,
		signal
	});
	return response.assets;
}

/**
 * Yields every asset matching a search, one page at a time. Used by the resync
 * path, where a tag may cover tens of thousands of assets.
 */
export async function* searchAllPages(
	search: MetadataSearch,
	signal?: AbortSignal
): AsyncGenerator<ImmichAsset[]> {
	const size = Math.min(search.size ?? MAX_SEARCH_SIZE, MAX_SEARCH_SIZE);
	let page = search.page ?? 1;

	while (true) {
		const assets = await searchMetadata({ ...search, page, size }, signal);
		if (assets.items.length > 0) yield assets.items;

		// Prefer the server's own cursor; fall back to a short page meaning the end.
		if (assets.nextPage) {
			const next = Number(assets.nextPage);
			if (!Number.isFinite(next) || next <= page) return;
			page = next;
		} else {
			return;
		}
	}
}

export function searchStatistics(search: MetadataSearch): Promise<{ total: number }> {
	return call<{ total: number }>('/search/statistics', { method: 'POST', body: search });
}

/* -------------------------------------------------------------------------- */
/* Media                                                                      */
/* -------------------------------------------------------------------------- */

export type ThumbnailSize = 'thumbnail' | 'preview' | 'fullsize';

export function fetchThumbnail(
	assetId: string,
	size: ThumbnailSize,
	signal?: AbortSignal
): Promise<Response> {
	return rawFetch(`/assets/${assetId}/thumbnail?size=${size}`, {
		headers: { accept: 'image/*' },
		signal
	});
}

/** Forwards the browser's Range header so seeking works. */
export function fetchVideo(
	assetId: string,
	range: string | null,
	signal?: AbortSignal
): Promise<Response> {
	return rawFetch(`/assets/${assetId}/video/playback`, {
		headers: range ? { accept: 'video/*', range } : { accept: 'video/*' },
		signal,
		timeoutMs: 120_000
	});
}
