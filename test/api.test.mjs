/**
 * API-level behaviour of the review loop, driven against the mock Immich.
 *
 * Covers: queue paging and filtering, decisions becoming Immich tags, exclusion
 * of decided assets, undo, changing a decision, audit mode, media proxying
 * (including Range), input validation, and resync.
 */
import {
	APP,
	MOCK,
	API_KEY,
	appPost,
	check,
	checkTrue,
	decide,
	mockState,
	progressFor,
	queueBatch,
	resetIndex,
	sleep,
	startApp,
	startMock,
	stats,
	stopAll,
	waitFor
} from './lib/harness.mjs';

export async function run() {
	resetIndex();
	await startMock();
	await startApp();

	/* ------------------------------------------------------- queue basics */

	const first = await queueBatch();
	checkTrue(
		'queue returns at least the requested number of cards',
		first.items.length >= 30,
		`got ${first.items.length}`
	);
	check('queue starts with nothing decided', 0, first.decided);
	checkTrue(
		'queue does NOT report a total (Immich only gives a page-size one)',
		first.total === undefined,
		`got total=${first.total}`
	);

	// The bug this guards: Immich's search sets `total` to the page size, so a
	// 100-asset page claimed a 100-asset library. The mock reproduces that, and
	// /api/progress goes to /search/statistics instead.
	const raw = await fetch(`${MOCK}/api/search/metadata`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', 'x-api-key': API_KEY },
		body: JSON.stringify({ size: 10, visibility: 'timeline' })
	}).then((response) => response.json());
	check("Immich's search total is only the page size", 10, raw.assets.total);

	const overall = await progressFor();
	check('progress reports the real filter total', 250, overall.total);
	check('progress starts with nothing reviewed', 0, overall.reviewed);
	check('progress remaining is the whole filter', 250, overall.remaining);
	checkTrue(
		'queue is ordered oldest first by default',
		first.items[0].takenAt < first.items.at(-1).takenAt,
		`${first.items[0].takenAt} -> ${first.items.at(-1).takenAt}`
	);
	checkTrue(
		'queue items carry derived camera and place metadata',
		first.items[0].camera !== null && first.items[0].place !== null,
		JSON.stringify({ camera: first.items[0].camera, place: first.items[0].place })
	);

	const videos = first.items.filter((item) => item.type === 'VIDEO');
	const video = videos[0];
	check(
		'video duration is parsed from millisecond durations',
		12.48,
		videos.find((item) => item.fileName === 'VID_1004.mp4')?.durationSeconds
	);
	check(
		"legacy H:MM:SS.mmm durations still parse (older Immich releases)",
		12.48,
		videos.find((item) => item.fileName === 'VID_1009.mp4')?.durationSeconds
	);
	checkTrue(
		'images carry no duration',
		first.items.every((item) => item.type !== 'IMAGE' || item.durationSeconds === null)
	);

	/* -------------------------------------------- filters reach Immich */

	const videosOnly = await queueBatch({ type: 'VIDEO' });
	const videoProgress = await progressFor({ type: 'VIDEO' });
	checkTrue(
		'type filter is applied server-side',
		videosOnly.items.every((item) => item.type === 'VIDEO') && videoProgress.total === 50,
		`progress total=${videoProgress.total}`
	);

	const dated = await queueBatch({ takenAfter: '2019-03-01T00:00:00.000Z' });
	const datedProgress = await progressFor({ takenAfter: '2019-03-01T00:00:00.000Z' });
	checkTrue(
		'date filter is applied server-side',
		dated.items.every((item) => item.takenAt >= '2019-03-01') &&
			datedProgress.total > 0 &&
			datedProgress.total < 250,
		`progress total=${datedProgress.total}, first=${dated.items[0]?.takenAt}`
	);

	/* --------------------------------------- decisions become Immich tags */

	const toDiscard = first.items.slice(0, 4);
	const toKeep = first.items.slice(4, 10);

	for (const item of toDiscard) {
		const response = await decide(item.id, 'discard');
		if (!response.ok) throw new Error(`decide failed: ${await response.text()}`);
	}
	for (const item of toKeep) {
		const response = await decide(item.id, 'keep');
		if (!response.ok) throw new Error(`decide failed: ${await response.text()}`);
	}

	// The flusher is debounced, so wait for the backlog rather than sleeping blind.
	await waitFor(async () => (await stats()).pendingSync === 0);

	let mock = await mockState();
	check('discards became Review/Discard tags in Immich', 4, mock.tagged['Review/Discard']);
	check('keeps became Review/Keep tags in Immich', 6, mock.tagged['Review/Keep']);
	checkTrue(
		'the nested tag hierarchy was created',
		mock.tags.includes('Review'),
		JSON.stringify(mock.tags)
	);

	const afterDecisions = await stats();
	check('sync backlog drains to zero', 0, afterDecisions.pendingSync);
	check('nothing was given up on', 0, afterDecisions.stuck);
	checkTrue(
		'stats match what was decided',
		afterDecisions.keep === 6 && afterDecisions.discard === 4,
		JSON.stringify(afterDecisions)
	);

	/* ------------------------------------- decided assets leave the queue */

	const second = await queueBatch();
	const decidedIds = new Set([...toDiscard, ...toKeep].map((item) => item.id));
	check(
		'decided assets are excluded from the queue',
		0,
		second.items.filter((item) => decidedIds.has(item.id)).length
	);
	check('queue reports the decided count', 10, second.decided);

	// The headline number the reviewer reads: it has to come down as tags land in
	// Immich, and to be scoped to the filter rather than to the whole index.
	const afterDeciding = await progressFor();
	check('progress counts what Immich has tagged', 10, afterDeciding.reviewed);
	check('progress splits keeps from discards', 6, afterDeciding.kept);
	check('progress splits discards from keeps', 4, afterDeciding.discarded);
	check('progress remaining drops by what was decided', 240, afterDeciding.remaining);
	check('progress total is unchanged by deciding', 250, afterDeciding.total);

	// Scoping: a filter matching only assets nobody has touched must read as
	// untouched, even though the index holds ten decisions.
	const untouched = await progressFor({ takenAfter: '2019-06-01T00:00:00.000Z' });
	check('progress is scoped to the filter, not the whole index', 0, untouched.reviewed);

	/* -------------------------------------------- nothing was destroyed */

	check('asset count in Immich is unchanged', 250, mock.assetCount);
	check('the app issued no destructive calls', [], mock.destructiveCalls);

	const trash = await fetch(`${MOCK}/api/search/metadata`, {
		method: 'POST',
		headers: { 'x-api-key': API_KEY, 'content-type': 'application/json' },
		body: JSON.stringify({ withDeleted: true, size: 1000 })
	}).then((r) => r.json());
	check('no asset was trashed', 0, trash.assets.items.filter((asset) => asset.isTrashed).length);

	/* ------------------------------------------------------------- undo */

	const undoTarget = toDiscard[0];
	const undoResponse = await appPost('/api/undo', { assetId: undoTarget.id });
	checkTrue('undo succeeds', undoResponse.ok, String(undoResponse.status));
	check('undo reports what it reverted', 'discard', (await undoResponse.json()).reverted);

	mock = await mockState();
	check('undo removed the tag in Immich', 3, mock.tagged['Review/Discard']);

	const third = await queueBatch();
	checkTrue(
		'the undone asset returns to the queue',
		third.items.some((item) => item.id === undoTarget.id),
		'not present in the queue'
	);

	/* --------------------------------------------- changing a decision */

	const flipTarget = toKeep[0];
	await decide(flipTarget.id, 'discard');
	await waitFor(async () => (await stats()).pendingSync === 0);
	await sleep(300); // the stale-tag removal is a separate call to the keep tag

	mock = await mockState();
	checkTrue(
		'flipping keep to discard moves the tag rather than adding one',
		mock.tagged['Review/Keep'] === 5 && mock.tagged['Review/Discard'] === 4,
		JSON.stringify(mock.tagged)
	);
	checkTrue(
		'an asset never carries both review tags',
		!(mock.taggedIds['Review/Keep'] ?? []).includes(flipTarget.id),
		'still tagged Review/Keep'
	);

	/* ------------------------------------------------------- audit mode */

	const audit = await queueBatch({ reviewDiscarded: true });
	const auditProgress = await progressFor({ reviewDiscarded: true });
	checkTrue(
		'audit mode lists exactly the discarded pile',
		audit.items.length === 4 && auditProgress.total === 4,
		`items=${audit.items.length}, progress total=${auditProgress.total}`
	);
	checkTrue(
		'audit mode counts the pile as unreviewed, not as already done',
		auditProgress.reviewed === 0 && auditProgress.remaining === auditProgress.total,
		JSON.stringify(auditProgress)
	);

	/* ---------------------------------------------------- media proxying */

	const preview = await fetch(`${APP}/media/${first.items[0].id}/preview?size=preview`);
	checkTrue(
		'preview proxies as an image',
		preview.ok && preview.headers.get('content-type') === 'image/jpeg',
		`${preview.status} ${preview.headers.get('content-type')}`
	);
	checkTrue(
		'the proxy does not leak the API key to the client',
		!JSON.stringify([...preview.headers]).includes(API_KEY),
		'api key found in response headers'
	);
	await preview.arrayBuffer();

	const fullVideo = await fetch(`${APP}/media/${video.id}/video`);
	checkTrue(
		'video proxies with byte ranges advertised',
		fullVideo.ok && fullVideo.headers.get('accept-ranges') === 'bytes',
		`${fullVideo.status} accept-ranges=${fullVideo.headers.get('accept-ranges')}`
	);
	await fullVideo.arrayBuffer();

	const ranged = await fetch(`${APP}/media/${video.id}/video`, {
		headers: { range: 'bytes=100-199' }
	});
	const rangedBody = await ranged.arrayBuffer();
	checkTrue(
		'Range requests return 206 with Content-Range intact (seeking works)',
		ranged.status === 206 &&
			ranged.headers.get('content-range') === 'bytes 100-199/1048576' &&
			rangedBody.byteLength === 100,
		`${ranged.status} ${ranged.headers.get('content-range')} len=${rangedBody.byteLength}`
	);

	/* ------------------------------------------------------- validation */

	check(
		'non-UUID asset ids are rejected by the media proxy',
		400,
		(await fetch(`${APP}/media/not-a-uuid/preview`)).status
	);
	check(
		'an invalid decision is rejected',
		400,
		(await appPost('/api/decide', { assetId: first.items[0].id, decision: 'nope' })).status
	);
	check(
		'an invalid assetId is rejected',
		400,
		(await appPost('/api/decide', { assetId: 'abc', decision: 'keep' })).status
	);

	/* ----------------------------------------------------------- resync */

	const before = await stats();
	const resyncResult = await appPost('/api/resync').then((r) => r.json());
	checkTrue(
		'resync reads the counts back from Immich',
		resyncResult.keep === before.keep && resyncResult.discard === before.discard,
		JSON.stringify({ resyncResult, was: before })
	);

	const after = await stats();
	checkTrue(
		'resync leaves the index consistent',
		after.keep === before.keep && after.discard === before.discard,
		JSON.stringify(after)
	);
	checkTrue('resync records a timestamp', Boolean(after.lastResyncAt), String(after.lastResyncAt));

	/* -------------------------------------------- paging to exhaustion */

	let page = 1;
	let collected = 0;
	let requests = 0;
	while (page !== null && requests < 40) {
		const batch = await queueBatch({}, page, 100);
		collected += batch.items.length;
		page = batch.nextPage;
		requests += 1;
	}
	checkTrue(
		'paging terminates and covers every undecided asset',
		page === null && collected >= 240,
		`collected=${collected}, requests=${requests}, finalPage=${page}`
	);

	stopAll();
}
