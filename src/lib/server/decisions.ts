import { getDb, getMeta, setMeta } from './db';
import { getReviewTags, invalidateReviewTags, tagIdFor } from './tags';
import { ImmichError, searchAllPages, tagAssets, untagAssets } from './immich';
import type { Decision } from '$lib/types';

/**
 * Recording, undoing and syncing review decisions.
 *
 * Writes are optimistic: a swipe lands in SQLite immediately and returns, so the
 * UI never waits on Immich. A debounced background flusher then batches the
 * pending rows into `PUT /api/tags/{id}/assets`. Tag writes are idempotent, so a
 * retry after a partial success is harmless.
 */

const FLUSH_DEBOUNCE_MS = 750;
const FLUSH_AT_PENDING = 25;
const FLUSH_BATCH = 500;
const MAX_ATTEMPTS = 5;
/** Wait before retrying rows that Immich individually rejected. */
const RETRY_REJECTED_MS = 10_000;

interface DecisionRow {
	asset_id: string;
	decision: Decision;
	decided_at: number;
	synced: number;
	attempts: number;
}

/* -------------------------------------------------------------------------- */
/* Statements — prepared on first use, since opening the DB at module scope    */
/* would make `vite build` create one as a side effect of analysis.            */
/* -------------------------------------------------------------------------- */

function statements() {
	const db = getDb();
	return {
		selectOne: db.prepare<[string], DecisionRow>('SELECT * FROM decisions WHERE asset_id = ?'),

		insert: db.prepare<[string, Decision, number]>(`
			INSERT INTO decisions (asset_id, decision, decided_at, synced, attempts)
			VALUES (?, ?, ?, 0, 0)
			ON CONFLICT(asset_id) DO UPDATE SET
				decision   = excluded.decision,
				decided_at = excluded.decided_at,
				synced     = 0,
				attempts   = 0
		`),

		delete: db.prepare<[string]>('DELETE FROM decisions WHERE asset_id = ?'),

		selectUnsynced: db.prepare<[Decision, number], DecisionRow>(`
			SELECT * FROM decisions
			WHERE synced = 0 AND decision = ? AND attempts < ${MAX_ATTEMPTS}
			ORDER BY decided_at
			LIMIT ?
		`),

		selectAllPending: db.prepare<[], DecisionRow>('SELECT * FROM decisions WHERE synced = 0'),

		countPending: db.prepare<[], { n: number }>(
			`SELECT COUNT(*) AS n FROM decisions WHERE synced = 0 AND attempts < ${MAX_ATTEMPTS}`
		),

		countStuck: db.prepare<[], { n: number }>(
			`SELECT COUNT(*) AS n FROM decisions WHERE synced = 0 AND attempts >= ${MAX_ATTEMPTS}`
		),

		countAll: db.prepare<[], { n: number }>('SELECT COUNT(*) AS n FROM decisions'),

		countByDecision: db.prepare<[], { decision: Decision; n: number }>(
			'SELECT decision, COUNT(*) AS n FROM decisions GROUP BY decision'
		),

		markSynced: db.prepare<[string]>(
			'UPDATE decisions SET synced = 1, attempts = 0 WHERE asset_id = ?'
		),

		bumpAttempts: db.prepare<[string]>(
			'UPDATE decisions SET attempts = attempts + 1 WHERE asset_id = ?'
		),

		deleteAll: db.prepare('DELETE FROM decisions'),

		insertSynced: db.prepare<[string, Decision, number]>(
			'INSERT OR REPLACE INTO decisions (asset_id, decision, decided_at, synced, attempts) VALUES (?, ?, ?, 1, 0)'
		)
	};
}

type Statements = ReturnType<typeof statements>;

let prepared: Statements | null = null;

function sql(): Statements {
	prepared ??= statements();
	return prepared;
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Returns the subset of `assetIds` that already have a decision.
 *
 * Chunked to stay well under SQLite's parameter limit; the queue builder hands
 * this a page of up to 1000 IDs at a time.
 */
export function decidedIdsAmong(assetIds: string[]): Set<string> {
	const decided = new Set<string>();
	if (assetIds.length === 0) return decided;

	const db = getDb();
	const CHUNK = 400;

	for (let i = 0; i < assetIds.length; i += CHUNK) {
		const chunk = assetIds.slice(i, i + CHUNK);
		const placeholders = chunk.map(() => '?').join(',');
		const rows = db
			.prepare<string[], { asset_id: string }>(
				`SELECT asset_id FROM decisions WHERE asset_id IN (${placeholders})`
			)
			.all(...chunk);
		for (const row of rows) decided.add(row.asset_id);
	}

	return decided;
}

export function getDecision(assetId: string): DecisionRow | null {
	return sql().selectOne.get(assetId) ?? null;
}

export interface DecisionStats {
	keep: number;
	discard: number;
	total: number;
	pendingSync: number;
	/** Decisions that failed to reach Immich too many times and were given up on. */
	stuck: number;
	lastResyncAt: string | null;
}

export function getStats(): DecisionStats {
	const s = sql();
	const stats: DecisionStats = {
		keep: 0,
		discard: 0,
		total: s.countAll.get()?.n ?? 0,
		pendingSync: s.countPending.get()?.n ?? 0,
		stuck: s.countStuck.get()?.n ?? 0,
		lastResyncAt: getMeta('last_resync_at')
	};
	for (const row of s.countByDecision.all()) {
		if (row.decision === 'keep') stats.keep = row.n;
		else stats.discard = row.n;
	}
	return stats;
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

export interface RecordResult {
	assetId: string;
	decision: Decision;
	/** The previous decision, if this asset was already reviewed. */
	previous: Decision | null;
}

/**
 * Records a decision locally and kicks off a background flush.
 *
 * If the asset had the opposite decision already synced to Immich, the stale tag
 * is removed first so an asset never carries both review tags at once.
 */
export async function recordDecision(assetId: string, decision: Decision): Promise<RecordResult> {
	const s = sql();
	const existing = s.selectOne.get(assetId);
	const previous = existing?.decision ?? null;

	s.insert.run(assetId, decision, Date.now());

	if (previous && previous !== decision && existing?.synced === 1) {
		// Best effort: if this fails the asset briefly carries both tags, which is
		// visible but not destructive. Surfacing the error would block the swipe for
		// no good reason, and the next resync will not undo the new decision.
		try {
			const tags = await getReviewTags();
			await untagAssets(tagIdFor(tags, previous), [assetId]);
		} catch (error) {
			console.error(`[decisions] failed to remove stale ${previous} tag from ${assetId}`, error);
			if (error instanceof ImmichError && error.status >= 400 && error.status < 500) {
				invalidateReviewTags();
			}
		}
	}

	scheduleFlush();
	return { assetId, decision, previous };
}

export interface UndoResult {
	assetId: string;
	/** The decision that was reverted, or null if there was nothing to undo. */
	reverted: Decision | null;
}

/**
 * Reverts a decision: drops the local row and removes the Immich tag.
 *
 * If the row was never synced there is no tag to remove, so the network call is
 * skipped entirely.
 */
export async function undoDecision(assetId: string): Promise<UndoResult> {
	const s = sql();
	const existing = s.selectOne.get(assetId);
	if (!existing) return { assetId, reverted: null };

	if (existing.synced === 1) {
		// Remove the tag first: if this throws, the local row stays and the UI reports
		// the failure, rather than the index and Immich silently disagreeing.
		const tags = await getReviewTags();
		try {
			await untagAssets(tagIdFor(tags, existing.decision), [assetId]);
		} catch (error) {
			// A 4xx here means the tag itself no longer exists, so there is nothing
			// left to remove and the undo has effectively already happened. Drop the
			// cached IDs so the next write recreates the tags.
			if (error instanceof ImmichError && error.status >= 400 && error.status < 500) {
				console.warn(`[decisions] untag rejected for ${assetId}; re-resolving the review tags`);
				invalidateReviewTags();
			} else {
				throw error;
			}
		}
	}

	s.delete.run(assetId);
	return { assetId, reverted: existing.decision };
}

/* -------------------------------------------------------------------------- */
/* Background flusher                                                         */
/* -------------------------------------------------------------------------- */

let flushTimer: NodeJS.Timeout | null = null;
let flushing = false;
let rerunRequested = false;
let consecutiveFailures = 0;

/** Debounced; flushes immediately once enough rows have piled up. */
export function scheduleFlush(): void {
	const pending = sql().countPending.get()?.n ?? 0;
	if (pending === 0) return;

	if (pending >= FLUSH_AT_PENDING) {
		void runFlush();
		return;
	}

	if (flushTimer) return;
	flushTimer = setTimeout(() => {
		flushTimer = null;
		void runFlush();
	}, FLUSH_DEBOUNCE_MS);
	// Never hold the process open just for a pending flush.
	flushTimer.unref?.();
}

async function runFlush(): Promise<void> {
	if (flushing) {
		rerunRequested = true;
		return;
	}
	flushing = true;

	try {
		do {
			rerunRequested = false;
			await flushOnce();
		} while (rerunRequested);

		consecutiveFailures = 0;

		// The request succeeded but Immich rejected some rows individually (they were
		// bumped, not marked synced). Nothing else will trigger a retry, so those rows
		// would sit here until the next swipe — schedule one.
		const stillPending = sql().countPending.get()?.n ?? 0;
		if (stillPending > 0) {
			console.warn(`[decisions] ${stillPending} decision(s) still unsynced; retrying shortly`);
			const retry = setTimeout(() => void runFlush(), RETRY_REJECTED_MS);
			retry.unref?.();
		}
	} catch (error) {
		consecutiveFailures += 1;

		// A 4xx on a tag write usually means the cached tag IDs are dead — someone
		// deleted the Review tag in Immich, which removes both children. Without
		// dropping the cache the retry would use the same dead IDs forever.
		if (error instanceof ImmichError && error.status >= 400 && error.status < 500) {
			console.warn('[decisions] tag write rejected; re-resolving the review tags');
			invalidateReviewTags();
		}

		// Cap the backoff at a minute. Rows stay synced = 0, so nothing is lost.
		const delay = Math.min(1000 * 2 ** consecutiveFailures, 60_000);
		console.error(
			`[decisions] flush failed (attempt ${consecutiveFailures}), retrying in ${delay}ms`,
			error
		);
		const retry = setTimeout(() => void runFlush(), delay);
		retry.unref?.();
	} finally {
		flushing = false;
	}
}

async function flushOnce(): Promise<void> {
	const s = sql();
	const db = getDb();
	const tags = await getReviewTags();

	const markManySynced = db.transaction((ids: string[]) => {
		for (const id of ids) s.markSynced.run(id);
	});
	const bumpMany = db.transaction((ids: string[]) => {
		for (const id of ids) s.bumpAttempts.run(id);
	});

	for (const decision of ['keep', 'discard'] as const) {
		while (true) {
			const rows = s.selectUnsynced.all(decision, FLUSH_BATCH);
			if (rows.length === 0) break;

			const ids = rows.map((row) => row.asset_id);
			const results = await tagAssets(tagIdFor(tags, decision), ids);

			// Immich returns a per-asset result. Anything that genuinely failed gets an
			// attempt counted against it rather than being retried forever.
			const failed = new Set(
				results.filter((result) => result.success === false).map((result) => result.id)
			);

			const succeeded = ids.filter((id) => !failed.has(id));
			if (succeeded.length > 0) markManySynced(succeeded);

			if (failed.size > 0) {
				bumpMany([...failed]);
				console.warn(
					`[decisions] ${failed.size} asset(s) failed to tag as ${decision}`,
					results.filter((result) => result.success === false).slice(0, 5)
				);
			}

			// A short page means the queue for this decision is drained.
			if (rows.length < FLUSH_BATCH) break;
		}
	}
}

/* -------------------------------------------------------------------------- */
/* Resync — rebuild the local index from Immich                               */
/* -------------------------------------------------------------------------- */

export interface ResyncResult {
	keep: number;
	discard: number;
	preservedPending: number;
}

/**
 * Rebuilds the local index from the Immich tags, which are the source of truth.
 *
 * This is what makes the SQLite file disposable: delete it and the next start
 * reconstructs it. Rows not yet pushed to Immich are carried across, since those
 * decisions exist nowhere else.
 */
export async function resync(): Promise<ResyncResult> {
	const s = sql();
	const db = getDb();
	const tags = await getReviewTags();

	const entries: Array<[string, Decision]> = [];
	const counts = { keep: 0, discard: 0 };

	// Fetch everything first, so a mid-way network failure leaves the existing
	// index untouched rather than half-rewritten.
	for (const decision of ['keep', 'discard'] as const) {
		for await (const page of searchAllPages({
			tagIds: [tagIdFor(tags, decision)],
			size: 1000,
			withExif: false,
			// Include trashed and archived assets: a decision still counts as made
			// even if the asset has since moved out of the timeline.
			withDeleted: true
		})) {
			for (const asset of page) {
				entries.push([asset.id, decision]);
				counts[decision] += 1;
			}
		}
	}

	const replaceAll = db.transaction(() => {
		const pending = s.selectAllPending.all();
		s.deleteAll.run();

		const now = Date.now();
		for (const [assetId, decision] of entries) s.insertSynced.run(assetId, decision, now);
		// Re-apply pending rows last so they win over the fetched state.
		for (const row of pending) s.insert.run(row.asset_id, row.decision, row.decided_at);

		return pending.length;
	});

	const preservedPending = replaceAll();
	setMeta('last_resync_at', new Date().toISOString());
	console.log(
		`[decisions] resynced ${counts.keep} kept, ${counts.discard} discarded, ${preservedPending} pending preserved`
	);

	return { ...counts, preservedPending };
}

/**
 * Rebuilds the index if it is empty or was built against a different Immich
 * account, then sweeps any decisions left unsynced by a previous run.
 */
export async function initialiseDecisions(immichUserId: string): Promise<void> {
	const knownInstance = getMeta('immich_instance_id');

	if (knownInstance !== immichUserId) {
		if (knownInstance !== null) {
			console.warn(
				`[decisions] index was built for a different Immich account (${knownInstance}); rebuilding`
			);
		}
		setMeta('immich_instance_id', immichUserId);
		await resync();
	} else if ((sql().countAll.get()?.n ?? 0) === 0) {
		await resync();
	}

	scheduleFlush();
}
