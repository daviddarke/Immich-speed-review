<script lang="ts">
	import { page } from '$app/state';
	import SwipeDeck from '$lib/components/SwipeDeck.svelte';
	import { describeFilter, paramsToFilter } from '$lib/filter';
	import type { Decision, FilterProgress, QueueItem, ReviewFilter } from '$lib/types';

	/** Refill the deck once it drops to this many cards. */
	const REFILL_AT = 8;
	/** Preview images to warm up ahead of the top card. */
	const PREFETCH_AHEAD = 4;
	const UNDO_LIMIT = 20;

	interface QueueBatch {
		items: QueueItem[];
		nextPage: number | null;
		decided: number;
		skipped: number;
	}

	interface UndoEntry {
		item: QueueItem;
		decision: Decision;
	}

	let items = $state<QueueItem[]>([]);
	let nextPage = $state<number | null>(1);
	let progress = $state<FilterProgress | null>(null);
	let loading = $state(false);
	let busy = $state(false);
	let errorMessage = $state<string | null>(null);
	let undoStack = $state<UndoEntry[]>([]);
	let session = $state({ keep: 0, discard: 0, skip: 0 });
	let announcement = $state('');

	let deckRef = $state<ReturnType<typeof SwipeDeck> | null>(null);

	const filter: ReviewFilter = paramsToFilter(new URLSearchParams(page.url.search));
	const filterLabel = describeFilter(filter);
	const exhausted = $derived(nextPage === null && items.length === 0);
	const seen = $derived(session.keep + session.discard);
	/**
	 * Exact, unlike the previous reading of `total` off the search response: real
	 * Immich sets that field to the size of the page, so a 100-asset page reported
	 * "100 left of 100" for a 55,000-asset library.
	 *
	 * The snapshot from /api/progress plus this session's own decisions. The only
	 * thing changing those counts while the deck is open is the reviewer, and undo
	 * puts the figure back because the session counters go down too. No polling.
	 */
	const total = $derived(progress?.total ?? 0);
	const remaining = $derived(progress ? Math.max(0, progress.remaining - seen) : items.length);
	const reviewed = $derived(progress ? Math.min(total, progress.reviewed + seen) : 0);

	/* ------------------------------------------------------------------ */
	/* Loading                                                            */
	/* ------------------------------------------------------------------ */

	async function loadMore(): Promise<void> {
		if (loading || nextPage === null) return;
		loading = true;

		try {
			// A whole stretch of the library can already be reviewed, so keep asking
			// until something fresh comes back rather than showing an empty deck.
			// Bounded so a pathological filter cannot spin here indefinitely.
			for (let attempt = 0; attempt < 100; attempt += 1) {
				if (nextPage === null) break;

				const response = await fetch('/api/queue', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ filter, page: nextPage, want: 30 })
				});

				if (!response.ok) {
					throw new Error((await response.text()) || `Queue request failed (${response.status})`);
				}

				const batch: QueueBatch = await response.json();
				nextPage = batch.nextPage;

				// Dedupe: a re-fetched page can hand back an asset we already hold.
				const known = new Set(items.map((item) => item.id));
				const fresh = batch.items.filter((item) => !known.has(item.id));
				if (fresh.length > 0) {
					items = [...items, ...fresh];
					break;
				}
			}

			errorMessage = null;
		} catch (cause) {
			errorMessage = cause instanceof Error ? cause.message : String(cause);
		} finally {
			loading = false;
		}
	}

	/**
	 * The filter's true counts, fetched once. Deliberately not bundled into the
	 * queue request: it costs three Immich statistics calls, and the deck must not
	 * wait on a progress readout to become swipeable.
	 */
	async function loadProgress(): Promise<void> {
		try {
			const response = await fetch('/api/progress', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ filter })
			});
			if (response.ok) progress = await response.json();
		} catch {
			// The readout is a nicety; a missing one must not stop the reviewing.
		}
	}

	// Initial fill, plus top-ups as the deck drains.
	$effect(() => {
		if (items.length <= REFILL_AT && nextPage !== null && !loading) {
			void loadMore();
		}
	});

	let askedForProgress = false;
	$effect(() => {
		if (askedForProgress) return;
		askedForProgress = true;
		void loadProgress();
	});

	// Warm the next few previews so a swipe reveals a loaded image, not a blank card.
	$effect(() => {
		for (const item of items.slice(1, 1 + PREFETCH_AHEAD)) {
			if (item.type === 'VIDEO') continue;
			const image = new Image();
			image.src = `/media/${item.id}/preview?size=preview`;
		}
	});

	/* ------------------------------------------------------------------ */
	/* Decisions                                                          */
	/* ------------------------------------------------------------------ */

	async function handleDecide(item: QueueItem, decision: Decision): Promise<void> {
		// Drop the card first: the request is optimistic, so the UI never stalls.
		items = items.filter((candidate) => candidate.id !== item.id);
		undoStack = [...undoStack, { item, decision }].slice(-UNDO_LIMIT);
		session = { ...session, [decision]: session[decision] + 1 };
		announcement = `${decision === 'keep' ? 'Kept' : 'Discarded'} ${item.fileName}`;

		try {
			const response = await fetch('/api/decide', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ assetId: item.id, decision })
			});
			if (!response.ok) throw new Error(await response.text());
			errorMessage = null;
		} catch (cause) {
			// Put it back rather than silently losing the decision.
			items = [item, ...items];
			undoStack = undoStack.filter((entry) => entry.item.id !== item.id);
			session = { ...session, [decision]: Math.max(0, session[decision] - 1) };
			errorMessage = `Could not record that decision: ${
				cause instanceof Error ? cause.message : String(cause)
			}`;
		}
	}

	function handleSkip(item: QueueItem): void {
		// Move to the back of what is loaded, so it comes round again this session
		// without being recorded either way.
		items = [...items.filter((candidate) => candidate.id !== item.id), item];
		session = { ...session, skip: session.skip + 1 };
		announcement = `Skipped ${item.fileName}`;
	}

	async function handleUndo(): Promise<void> {
		const entry = undoStack.at(-1);
		if (!entry || busy) return;

		busy = true;
		undoStack = undoStack.slice(0, -1);

		try {
			const response = await fetch('/api/undo', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ assetId: entry.item.id })
			});
			if (!response.ok) throw new Error(await response.text());

			items = [entry.item, ...items.filter((candidate) => candidate.id !== entry.item.id)];
			session = {
				...session,
				[entry.decision]: Math.max(0, session[entry.decision] - 1)
			};
			announcement = `Undid ${entry.decision} on ${entry.item.fileName}`;
			errorMessage = null;
		} catch (cause) {
			undoStack = [...undoStack, entry];
			errorMessage = `Could not undo: ${cause instanceof Error ? cause.message : String(cause)}`;
		} finally {
			busy = false;
		}
	}

	/* ------------------------------------------------------------------ */
	/* Keyboard                                                           */
	/* ------------------------------------------------------------------ */

	function onKeydown(event: KeyboardEvent) {
		if (event.metaKey || event.ctrlKey || event.altKey) {
			// Cmd/Ctrl+Z is the one modifier combination worth claiming.
			if (event.key.toLowerCase() === 'z' && (event.metaKey || event.ctrlKey)) {
				event.preventDefault();
				void handleUndo();
			}
			return;
		}

		switch (event.key) {
			case 'ArrowLeft':
				event.preventDefault();
				deckRef?.trigger('discard');
				break;
			case 'ArrowRight':
				event.preventDefault();
				deckRef?.trigger('keep');
				break;
			case 'ArrowUp':
				event.preventDefault();
				deckRef?.trigger('skip');
				break;
			case 'u':
			case 'U':
				event.preventDefault();
				void handleUndo();
				break;
		}
	}
</script>

<svelte:window onkeydown={onKeydown} />

<svelte:head>
	<title>Reviewing · {filterLabel}</title>
</svelte:head>

<main>
	<header>
		<a class="back" href="/" aria-label="Back to filters">←</a>
		<div class="titles">
			<h1>{filterLabel}</h1>
			<p class="counts">
				{#if progress === null}
					Counting…
				{:else if total === 0}
					No matches
				{:else if filter.reviewDiscarded}
					{remaining.toLocaleString()} of {total.toLocaleString()} in the discard pile
				{:else}
					{remaining.toLocaleString()} left of {total.toLocaleString()}
					{#if progress.reviewed > 0}
						· {progress.reviewed.toLocaleString()} reviewed before
					{/if}
				{/if}
				{#if seen > 0}
					· this session {session.keep} kept, {session.discard} discarded
				{/if}
			</p>
		</div>
	</header>

	{#if total > 0}
		<div
			class="progress"
			role="progressbar"
			aria-valuemin="0"
			aria-valuemax={total}
			aria-valuenow={reviewed}
		>
			<span style:width={`${Math.min(100, (reviewed / total) * 100)}%`}></span>
		</div>
	{/if}

	{#if errorMessage}
		<div class="error" role="alert">
			{errorMessage}
			<button onclick={() => (errorMessage = null)} aria-label="Dismiss">✕</button>
		</div>
	{/if}

	<div class="deck-area">
		{#if exhausted}
			<div class="done">
				<h2>All done</h2>
				<p>
					Nothing left matching this filter. You kept {session.keep} and discarded {session.discard} this
					session.
				</p>
				<a href="/">Pick another filter</a>
			</div>
		{:else}
			<SwipeDeck
				bind:this={deckRef}
				{items}
				{busy}
				canUndo={undoStack.length > 0}
				onDecide={handleDecide}
				onSkip={handleSkip}
				onUndo={handleUndo}
			/>
		{/if}
	</div>

	<p class="hints">
		Swipe or use <kbd>←</kbd> discard · <kbd>→</kbd> keep · <kbd>↑</kbd> skip · <kbd>U</kbd> undo
	</p>

	<div class="sr-only" aria-live="polite">{announcement}</div>
</main>

<style>
	main {
		/*
		 * Flex, not grid rows: the progress bar and the error banner are both
		 * conditional, and positional `grid-template-rows` silently handed the
		 * `1fr` to whichever child happened to land on it — collapsing the deck
		 * to nothing whenever an element above it was absent.
		 */
		display: flex;
		flex-direction: column;
		gap: 10px;
		height: 100dvh;
		padding: max(12px, env(safe-area-inset-top)) 12px max(12px, env(safe-area-inset-bottom));
		max-width: 720px;
		margin: 0 auto;
		min-height: 0;
	}

	header {
		display: grid;
		grid-template-columns: auto 1fr;
		align-items: center;
		gap: 10px;
		flex: 0 0 auto;
	}

	.back {
		display: grid;
		place-items: center;
		width: 36px;
		height: 36px;
		border-radius: 10px;
		background: var(--surface-2);
		text-decoration: none;
		font-size: 18px;
	}

	.titles {
		min-width: 0;
	}

	h1 {
		margin: 0;
		font-size: 15px;
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.counts {
		margin: 2px 0 0;
		font-size: 12px;
		color: var(--text-dim);
	}

	.progress {
		flex: 0 0 auto;
		height: 4px;
		border-radius: 999px;
		background: var(--surface-2);
		overflow: hidden;
	}

	.progress span {
		display: block;
		height: 100%;
		background: var(--accent);
		transition: width 200ms ease;
	}

	.error {
		display: flex;
		flex: 0 0 auto;
		gap: 8px;
		align-items: center;
		padding: 10px 12px;
		border-radius: 10px;
		background: color-mix(in srgb, var(--discard) 20%, var(--surface));
		border: 1px solid color-mix(in srgb, var(--discard) 45%, var(--border));
		font-size: 13px;
	}

	.error button {
		margin-left: auto;
		border: 0;
		background: none;
		font-size: 14px;
	}

	/* The deck takes every pixel the fixed-height rows above and below leave. */
	.deck-area {
		display: grid;
		flex: 1 1 auto;
		min-height: 0;
	}

	.done {
		display: grid;
		place-content: center;
		justify-items: center;
		gap: 6px;
		height: 100%;
		text-align: center;
		border: 1px dashed var(--border);
		border-radius: var(--radius);
		padding: 24px;
	}

	.done h2 {
		margin: 0;
		font-size: 20px;
	}

	.done p {
		margin: 0;
		max-width: 34ch;
		color: var(--text-dim);
		font-size: 14px;
	}

	.hints {
		margin: 0;
		flex: 0 0 auto;
		text-align: center;
		font-size: 11px;
		color: var(--text-dim);
	}

	kbd {
		padding: 1px 5px;
		border: 1px solid var(--border);
		border-radius: 4px;
		background: var(--surface-2);
		font-size: 10px;
	}

	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
</style>
