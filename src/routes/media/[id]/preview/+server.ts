import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchThumbnail, ImmichError, type ThumbnailSize } from '$lib/server/immich';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIZES: ThumbnailSize[] = ['thumbnail', 'preview', 'fullsize'];

/**
 * GET /media/{id}/preview?size=preview -> streams the Immich thumbnail.
 *
 * Proxying rather than linking to Immich directly is what lets the browser show
 * images without ever holding the API key. The body is streamed, not buffered.
 */
export const GET: RequestHandler = async ({ params, url, request, setHeaders }) => {
	if (!UUID.test(params.id)) throw error(400, 'Not a valid asset id');

	const requested = url.searchParams.get('size') as ThumbnailSize | null;
	const size: ThumbnailSize = requested && SIZES.includes(requested) ? requested : 'preview';

	let upstream: Response;
	try {
		upstream = await fetchThumbnail(params.id, size, request.signal);
	} catch (cause) {
		if (cause instanceof ImmichError) {
			throw error(cause.status === 404 ? 404 : 502, `Could not load thumbnail: ${cause.message}`);
		}
		throw cause;
	}

	// Immich renditions are immutable for a given asset+size, so let the browser
	// keep them. `private` because this proxy is authenticated on our behalf.
	setHeaders({ 'cache-control': 'private, max-age=86400' });

	return new Response(upstream.body, {
		status: upstream.status,
		headers: {
			'content-type': upstream.headers.get('content-type') ?? 'image/jpeg',
			...(upstream.headers.get('content-length')
				? { 'content-length': upstream.headers.get('content-length')! }
				: {})
		}
	});
};
