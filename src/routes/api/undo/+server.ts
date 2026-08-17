import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { undoDecision } from '$lib/server/decisions';
import { ensureReady } from '$lib/server/startup';
import { ImmichError } from '$lib/server/immich';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/undo -> revert a decision and remove the Immich tag.
 *
 * Unlike /api/decide this awaits the Immich call, because the user is watching
 * for the tag to actually disappear and a silent failure would be confusing.
 */
export const POST: RequestHandler = async ({ request }) => {
	await ensureReady();

	let body: { assetId?: string };
	try {
		body = await request.json();
	} catch {
		throw error(400, 'Expected a JSON body');
	}

	if (!body.assetId || !UUID.test(body.assetId)) throw error(400, 'assetId must be a UUID');

	try {
		return json(await undoDecision(body.assetId));
	} catch (cause) {
		if (cause instanceof ImmichError) {
			throw error(502, `Immich rejected the untag: ${cause.message}`);
		}
		throw cause;
	}
};
