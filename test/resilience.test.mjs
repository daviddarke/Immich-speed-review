/**
 * The two properties the whole design rests on:
 *
 *   1. The SQLite index is DISPOSABLE — delete it and it rebuilds from the
 *      Immich tags, which are the source of truth.
 *   2. Decisions survive Immich being unreachable, and flush when it returns.
 *
 * Plus a standing check that the app never issues a destructive call.
 */
import {
	APP,
	API_KEY,
	MOCK,
	appPost,
	check,
	checkTrue,
	decide,
	deleteIndexFile,
	DB_PATH,
	getAppLog,
	mockState,
	queueIds,
	resetIndex,
	startApp,
	startMock,
	stats,
	stopAll,
	stopApp,
	stopMock,
	waitFor
} from './lib/harness.mjs';
import { existsSync } from 'node:fs';

export async function run() {
	resetIndex();
	await startMock();
	await startApp();

	/* ------------------------------------------------------------- setup */

	const ids = await queueIds(12);
	checkTrue('got 12 assets to decide on', ids.length === 12, `got ${ids.length}`);

	for (const [i, id] of ids.entries()) {
		const response = await decide(id, i % 3 === 0 ? 'discard' : 'keep');
		if (!response.ok) throw new Error(`decide failed: ${await response.text()}`);
	}
	await waitFor(async () => (await stats()).pendingSync === 0);

	const before = await stats();
	checkTrue(
		'decisions were recorded (8 keep, 4 discard)',
		before.keep === 8 && before.discard === 4,
		JSON.stringify(before)
	);

	let mock = await mockState();
	check('keeps reached Immich as tags', before.keep, mock.tagged['Review/Keep']);
	check('discards reached Immich as tags', before.discard, mock.tagged['Review/Discard']);

	/* ------------------------------- 1. the index is disposable */

	console.log('\n--- deleting the SQLite index and restarting ---');
	stopApp();
	deleteIndexFile();
	check('the index file is gone', false, existsSync(DB_PATH));

	await startApp();
	const rebuilt = await stats();
	check('keep count was rebuilt from the tags', before.keep, rebuilt.keep);
	check('discard count was rebuilt from the tags', before.discard, rebuilt.discard);
	checkTrue(
		'the rebuild was logged',
		/resynced \d+ kept/.test(getAppLog()),
		getAppLog().slice(-200)
	);

	const stillExcluded = await queueIds(30);
	check(
		'the rebuilt index still excludes every decided asset',
		0,
		stillExcluded.filter((id) => ids.includes(id)).length
	);

	/* ------------------------------- 2. Immich unreachable */

	console.log('\n--- taking Immich down mid-session ---');
	const offlineIds = await queueIds(5);
	stopMock();

	const codes = [];
	for (const id of offlineIds) codes.push((await decide(id, 'discard')).status);
	check('decisions are still accepted with Immich down', [200, 200, 200, 200, 200], codes);

	const offline = await stats();
	check('they are held as pending sync', 5, offline.pendingSync);
	check('and they already count as decisions locally', before.discard + 5, offline.discard);

	// The queue itself cannot be built during an outage — it is assembled from an
	// Immich search. Recording decisions is what has to keep working, and does.
	const queueDuringOutage = await appPost('/api/queue', { filter: {}, page: 1, want: 30 });
	check('the queue reports a clear 502 while Immich is down', 502, queueDuringOutage.status);

	console.log('--- bringing Immich back ---');
	await startMock();
	// Nudge the flusher, whose backoff may be mid-wait.
	await decide(offlineIds[0], 'discard');
	const drained = await waitFor(async () => (await stats()).pendingSync === 0, 60_000);
	checkTrue('the backlog flushed once Immich returned', drained, JSON.stringify(await stats()));
	check('nothing was given up on', 0, (await stats()).stuck);

	mock = await mockState();
	checkTrue(
		'the offline decisions landed in Immich',
		(mock.tagged['Review/Discard'] ?? 0) >= 5,
		`${mock.tagged['Review/Discard'] ?? 0} tagged`
	);
	checkTrue(
		'the review tags were re-resolved after the restart',
		mock.tags.includes('Review/Discard') && mock.tags.includes('Review'),
		JSON.stringify(mock.tags)
	);

	/* ------------------------------- 3. nothing destroyed, ever */

	check('asset count in Immich is unchanged', 250, mock.assetCount);
	check('the app issued no destructive calls', [], mock.destructiveCalls);

	const trash = await fetch(`${MOCK}/api/search/metadata`, {
		method: 'POST',
		headers: { 'x-api-key': API_KEY, 'content-type': 'application/json' },
		body: JSON.stringify({ withDeleted: true, size: 1000 })
	}).then((r) => r.json());
	check('no asset is trashed', 0, trash.assets.items.filter((asset) => asset.isTrashed).length);

	stopAll();
}
