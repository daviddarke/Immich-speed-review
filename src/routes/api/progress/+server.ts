import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getFilterProgress } from '$lib/server/queue';
import { ensureReady } from '$lib/server/startup';
import { ImmichError } from '$lib/server/immich';
import type { ReviewFilter } from '$lib/types';

/**
 * POST /api/progress -> how many assets a filter holds, and how many of those
 * have already been reviewed.
 *
 * Separate from /api/queue because it costs three Immich round-trips and the
 * answer only changes by what this session decides. The client asks once and
 * subtracts its own decisions from there.
 *
 * POST rather than GET because the filter is a structured object; read-only
 * despite the verb, like /api/queue.
 */
export const POST: RequestHandler = async ({ request }) => {
	await ensureReady();

	let body: { filter?: ReviewFilter };
	try {
		body = await request.json();
	} catch {
		throw error(400, 'Expected a JSON body');
	}

	try {
		return json(await getFilterProgress(body.filter ?? {}));
	} catch (cause) {
		if (cause instanceof ImmichError) {
			throw error(502, `Immich rejected the statistics search: ${cause.message}`);
		}
		throw cause;
	}
};
