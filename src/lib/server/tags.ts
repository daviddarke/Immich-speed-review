import { getConfig } from './config';
import { getAllTags, upsertTags } from './immich';
import type { ImmichTag } from '$lib/types';
import type { Decision } from '$lib/types';

/**
 * Resolves the two review tags in Immich, creating them if absent.
 *
 * Immich treats "/" in a tag name as hierarchy, so "Review/Keep" nests under a
 * "Review" parent and both show up as a tidy group in Immich's own UI. The
 * upsert endpoint is idempotent, so calling this repeatedly is harmless.
 */

export interface ReviewTags {
	keep: ImmichTag;
	discard: ImmichTag;
}

let cached: ReviewTags | null = null;
let inFlight: Promise<ReviewTags> | null = null;

function findByValue(tags: ImmichTag[], value: string): ImmichTag | undefined {
	// Immich stores the full path in `value`. Compare case-insensitively because
	// tag paths are matched that way server-side.
	const wanted = value.toLowerCase();
	return tags.find((tag) => tag.value.toLowerCase() === wanted);
}

async function resolve(): Promise<ReviewTags> {
	const { keepTag, discardTag } = getConfig();
	const wanted = [keepTag, discardTag];

	// Look first — avoids a write on every boot.
	let tags = await getAllTags();
	let keep = findByValue(tags, keepTag);
	let discard = findByValue(tags, discardTag);

	if (!keep || !discard) {
		// upsertTags returns the tags it touched, but not reliably the parents, so
		// re-list afterwards rather than trusting the response shape.
		await upsertTags(wanted);
		tags = await getAllTags();
		keep = findByValue(tags, keepTag);
		discard = findByValue(tags, discardTag);
	}

	if (!keep || !discard) {
		throw new Error(
			`Could not create or find the review tags "${keepTag}" and "${discardTag}". ` +
				`Does the API key have tag.create and tag.read permissions?`
		);
	}

	return { keep, discard };
}

/** Cached after the first successful resolve; failures are not cached. */
export async function getReviewTags(): Promise<ReviewTags> {
	if (cached) return cached;
	if (!inFlight) {
		inFlight = resolve()
			.then((tags) => {
				cached = tags;
				return tags;
			})
			.finally(() => {
				inFlight = null;
			});
	}
	return inFlight;
}

/**
 * Drops the cached tag IDs so the next call re-resolves them.
 *
 * Needed because the IDs can stop being valid underneath us: deleting the
 * "Review" tag in Immich's own UI removes both children, and every subsequent
 * tag write would fail forever against the dead IDs. Callers that see a tag call
 * rejected invalidate here so the retry recreates the tags.
 */
export function invalidateReviewTags(): void {
	cached = null;
}

export function tagIdFor(tags: ReviewTags, decision: Decision): string {
	return decision === 'keep' ? tags.keep.id : tags.discard.id;
}
