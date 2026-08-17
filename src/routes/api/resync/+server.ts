import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { resync } from '$lib/server/decisions';
import { ensureReady } from '$lib/server/startup';
import { ImmichError } from '$lib/server/immich';

/**
 * POST /api/resync -> rebuild the local index from the Immich tags.
 *
 * The tags are the source of truth, so this is always safe to run. Decisions not
 * yet pushed to Immich are preserved, since they exist nowhere else.
 */
export const POST: RequestHandler = async () => {
	await ensureReady();
	try {
		return json(await resync());
	} catch (cause) {
		if (cause instanceof ImmichError) {
			throw error(502, `Immich rejected the resync search: ${cause.message}`);
		}
		throw cause;
	}
};
