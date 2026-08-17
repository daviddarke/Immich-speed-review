import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchVideo, ImmichError } from '$lib/server/immich';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /media/{id}/video -> streams the Immich playback rendition.
 *
 * The browser's Range header is forwarded upstream and the 206 status,
 * Content-Range and Accept-Ranges are passed straight back. Dropping any of
 * those breaks seeking and, on Safari, playback entirely.
 */
export const GET: RequestHandler = async ({ params, request }) => {
	if (!UUID.test(params.id)) throw error(400, 'Not a valid asset id');

	const range = request.headers.get('range');

	let upstream: Response;
	try {
		upstream = await fetchVideo(params.id, range, request.signal);
	} catch (cause) {
		if (cause instanceof ImmichError) {
			throw error(cause.status === 404 ? 404 : 502, `Could not load video: ${cause.message}`);
		}
		throw cause;
	}

	const headers = new Headers({
		'content-type': upstream.headers.get('content-type') ?? 'video/mp4',
		'accept-ranges': upstream.headers.get('accept-ranges') ?? 'bytes',
		'cache-control': 'private, max-age=3600'
	});
	for (const header of ['content-length', 'content-range', 'etag', 'last-modified']) {
		const value = upstream.headers.get(header);
		if (value) headers.set(header, value);
	}

	return new Response(upstream.body, { status: upstream.status, headers });
};
