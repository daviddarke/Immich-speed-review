import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getStats, type DecisionStats } from '$lib/server/decisions';
import { getStartupState } from '$lib/server/startup';
import { getReviewTags } from '$lib/server/tags';

const EMPTY: DecisionStats = {
	keep: 0,
	discard: 0,
	total: 0,
	pendingSync: 0,
	stuck: 0,
	lastResyncAt: null
};

/**
 * GET /api/stats -> decision counts, sync backlog and startup health.
 *
 * Deliberately does not call ensureReady(): its whole job is to report *why*
 * startup failed, so it must keep answering when nothing else can. Every read is
 * therefore individually guarded.
 */
export const GET: RequestHandler = async () => {
	const startup = getStartupState();

	let stats = EMPTY;
	try {
		stats = getStats();
	} catch (cause) {
		// Config missing or the database could not be opened; startup.error will say.
		console.error('[stats] could not read the decision index', cause);
	}

	let tags: { keep: string; discard: string } | null = null;
	if (startup.ready) {
		try {
			const resolved = await getReviewTags();
			tags = { keep: resolved.keep.value, discard: resolved.discard.value };
		} catch {
			/* startup.error already covers this */
		}
	}

	return json({ startup, stats, tags });
};
