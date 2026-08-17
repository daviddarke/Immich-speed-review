import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { recordDecision } from '$lib/server/decisions';
import { ensureReady } from '$lib/server/startup';
import type { Decision } from '$lib/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * POST /api/decide -> record a keep/discard.
 *
 * Returns as soon as the decision is durable locally. The Immich tag is written
 * by the background flusher, so a swipe never waits on a network round-trip.
 */
export const POST: RequestHandler = async ({ request }) => {
	await ensureReady();

	let body: { assetId?: string; decision?: Decision };
	try {
		body = await request.json();
	} catch {
		throw error(400, 'Expected a JSON body');
	}

	const { assetId, decision } = body;
	if (!assetId || !UUID.test(assetId)) throw error(400, 'assetId must be a UUID');
	if (decision !== 'keep' && decision !== 'discard') {
		throw error(400, 'decision must be "keep" or "discard"');
	}

	const result = await recordDecision(assetId, decision);
	return json(result);
};
