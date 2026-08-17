import { json, error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getQueueBatch } from '$lib/server/queue';
import { ensureReady } from '$lib/server/startup';
import { ImmichError } from '$lib/server/immich';
import type { ReviewFilter } from '$lib/types';

/**
 * POST /api/queue -> the next batch of undecided assets.
 *
 * POST rather than GET because the filter is a structured object; this is an
 * internal, read-only endpoint despite the verb.
 */
export const POST: RequestHandler = async ({ request }) => {
	await ensureReady();

	let body: { filter?: ReviewFilter; page?: number; want?: number };
	try {
		body = await request.json();
	} catch {
		throw error(400, 'Expected a JSON body');
	}

	const page = Number.isFinite(body.page) ? Number(body.page) : 1;
	const want = Math.min(Math.max(Number(body.want) || 30, 1), 100);

	try {
		const batch = await getQueueBatch(body.filter ?? {}, page, want, request.signal);
		return json(batch);
	} catch (cause) {
		if (cause instanceof ImmichError) {
			throw error(502, `Immich rejected the search: ${cause.message}`);
		}
		throw cause;
	}
};
