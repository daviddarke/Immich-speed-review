<script lang="ts">
	import { filterToParams } from '$lib/filter';
	import type { ReviewFilter } from '$lib/types';

	interface StatsResponse {
		startup: { ready: boolean; error: string | null; immichUser: string | null };
		stats: {
			keep: number;
			discard: number;
			total: number;
			pendingSync: number;
			stuck: number;
			lastResyncAt: string | null;
		};
		tags: { keep: string; discard: string } | null;
	}

	let stats = $state<StatsResponse | null>(null);
	let statsError = $state<string | null>(null);
	let resyncing = $state(false);

	// Phase 1 keeps the filter deliberately small; the full builder lands in phase 2.
	let mediaType = $state<'ALL' | 'IMAGE' | 'VIDEO'>('ALL');
	let after = $state('');
	let before = $state('');
	let order = $state<'asc' | 'desc'>('asc');
	let notInAlbum = $state(false);
	let skipFavourites = $state(false);

	const filter = $derived.by((): ReviewFilter => {
		const built: ReviewFilter = { order };
		if (mediaType !== 'ALL') built.type = mediaType;
		// Dates arrive as YYYY-MM-DD; widen to cover the whole day either end.
		if (after) built.takenAfter = `${after}T00:00:00.000Z`;
		if (before) built.takenBefore = `${before}T23:59:59.999Z`;
		if (notInAlbum) built.isNotInAlbum = true;
		if (skipFavourites) built.isFavorite = false;
		return built;
	});

	const reviewHref = $derived(`/review?${filterToParams(filter)}`);
	const auditHref = $derived(`/review?${filterToParams({ ...filter, reviewDiscarded: true })}`);

	async function loadStats(): Promise<void> {
		try {
			const response = await fetch('/api/stats');
			if (!response.ok) throw new Error(await response.text());
			stats = await response.json();
			statsError = null;
		} catch (cause) {
			statsError = cause instanceof Error ? cause.message : String(cause);
		}
	}

	async function runResync(): Promise<void> {
		resyncing = true;
		try {
			const response = await fetch('/api/resync', { method: 'POST' });
			if (!response.ok) throw new Error(await response.text());
			await loadStats();
		} catch (cause) {
			statsError = cause instanceof Error ? cause.message : String(cause);
		} finally {
			resyncing = false;
		}
	}

	$effect(() => {
		void loadStats();
	});
</script>

<svelte:head>
	<title>Immich Review</title>
</svelte:head>

<main>
	<h1>Immich Review</h1>
	<p class="lede">
		Swipe right to keep, left to discard. Discarding only applies a tag in Immich — nothing is
		deleted or moved to the trash.
	</p>

	{#if stats?.startup.error}
		<div class="panel bad" role="alert">
			<strong>Cannot reach Immich</strong>
			<p>{stats.startup.error}</p>
			<p class="hint">Check IMMICH_URL and IMMICH_API_KEY in your .env, then reload.</p>
		</div>
	{:else if statsError}
		<div class="panel bad" role="alert"><strong>Status unavailable</strong><p>{statsError}</p></div>
	{/if}

	<section class="panel">
		<h2>Filter</h2>

		<div class="field">
			<span class="label">Media</span>
			<div class="segmented" role="group" aria-label="Media type">
				{#each [['ALL', 'Everything'], ['IMAGE', 'Photos'], ['VIDEO', 'Videos']] as const as [value, label]}
					<button
						class:selected={mediaType === value}
						aria-pressed={mediaType === value}
						onclick={() => (mediaType = value)}
					>
						{label}
					</button>
				{/each}
			</div>
		</div>

		<div class="field two">
			<label>
				<span class="label">Taken after</span>
				<input type="date" bind:value={after} />
			</label>
			<label>
				<span class="label">Taken before</span>
				<input type="date" bind:value={before} />
			</label>
		</div>

		<div class="field">
			<span class="label">Order</span>
			<div class="segmented" role="group" aria-label="Order">
				<button
					class:selected={order === 'asc'}
					aria-pressed={order === 'asc'}
					onclick={() => (order = 'asc')}>Oldest first</button
				>
				<button
					class:selected={order === 'desc'}
					aria-pressed={order === 'desc'}
					onclick={() => (order = 'desc')}>Newest first</button
				>
			</div>
		</div>

		<label class="check">
			<input type="checkbox" bind:checked={notInAlbum} />
			<span>Only assets not in any album</span>
		</label>

		<label class="check">
			<input type="checkbox" bind:checked={skipFavourites} />
			<span>Skip favourites</span>
		</label>

		<a class="start" href={reviewHref}>Start reviewing</a>
	</section>

	<section class="panel">
		<h2>Status</h2>
		{#if stats}
			<dl>
				<div><dt>Immich account</dt><dd>{stats.startup.immichUser ?? '—'}</dd></div>
				<div><dt>Kept</dt><dd>{stats.stats.keep.toLocaleString()}</dd></div>
				<div><dt>Discarded</dt><dd>{stats.stats.discard.toLocaleString()}</dd></div>
				<div>
					<dt>Waiting to sync</dt>
					<dd class:warn={stats.stats.pendingSync > 0}>{stats.stats.pendingSync}</dd>
				</div>
				{#if stats.stats.stuck > 0}
					<div>
						<dt>Failed to sync</dt>
						<dd class="bad-value">{stats.stats.stuck}</dd>
					</div>
				{/if}
				{#if stats.tags}
					<div><dt>Tags</dt><dd>{stats.tags.keep} / {stats.tags.discard}</dd></div>
				{/if}
			</dl>

			<p class="hint">
				The local index is a cache. Deleting it is safe — it rebuilds from the Immich tags.
				{#if stats.stats.lastResyncAt}
					Last rebuilt {new Date(stats.stats.lastResyncAt).toLocaleString()}.
				{/if}
			</p>

			<div class="row">
				<button class="secondary" onclick={runResync} disabled={resyncing}>
					{resyncing ? 'Rebuilding…' : 'Rebuild from Immich'}
				</button>
				{#if stats.stats.discard > 0}
					<a class="secondary" href={auditHref}>Review discarded pile</a>
				{/if}
			</div>
		{:else}
			<p class="hint">Loading…</p>
		{/if}
	</section>
</main>

<style>
	main {
		max-width: 640px;
		margin: 0 auto;
		padding: 28px 16px 48px;
		display: grid;
		gap: 16px;
	}

	h1 {
		margin: 0;
		font-size: 24px;
	}

	.lede {
		margin: 0;
		color: var(--text-dim);
		font-size: 14px;
		line-height: 1.5;
	}

	.panel {
		display: grid;
		gap: 12px;
		padding: 16px;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface);
	}

	.panel.bad {
		background: color-mix(in srgb, var(--discard) 14%, var(--surface));
		border-color: color-mix(in srgb, var(--discard) 40%, var(--border));
		gap: 6px;
	}

	.panel.bad p {
		margin: 0;
		font-size: 13px;
	}

	h2 {
		margin: 0;
		font-size: 13px;
		text-transform: uppercase;
		letter-spacing: 0.08em;
		color: var(--text-dim);
	}

	.field {
		display: grid;
		gap: 6px;
	}

	.field.two {
		grid-template-columns: 1fr 1fr;
		gap: 10px;
	}

	.field.two label {
		display: grid;
		gap: 6px;
	}

	.label {
		font-size: 12px;
		color: var(--text-dim);
	}

	.segmented {
		display: flex;
		gap: 4px;
		padding: 4px;
		border-radius: 10px;
		background: var(--bg);
		border: 1px solid var(--border);
	}

	.segmented button {
		flex: 1;
		padding: 8px 6px;
		border: 0;
		border-radius: 7px;
		background: none;
		font-size: 13px;
		color: var(--text-dim);
	}

	.segmented button.selected {
		background: var(--surface-2);
		color: var(--text);
		font-weight: 600;
	}

	input[type='date'] {
		padding: 9px 10px;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--bg);
		color: var(--text);
		font: inherit;
		font-size: 14px;
		width: 100%;
	}

	.check {
		display: flex;
		gap: 9px;
		align-items: center;
		font-size: 14px;
	}

	.check input {
		width: 18px;
		height: 18px;
		accent-color: var(--accent);
	}

	.start {
		margin-top: 4px;
		padding: 14px;
		border-radius: 12px;
		background: var(--accent);
		color: #fff;
		text-align: center;
		font-weight: 600;
		text-decoration: none;
	}

	dl {
		margin: 0;
		display: grid;
		gap: 6px;
		font-size: 14px;
	}

	dl > div {
		display: flex;
		justify-content: space-between;
		gap: 12px;
	}

	dt {
		color: var(--text-dim);
	}

	dd {
		margin: 0;
		font-variant-numeric: tabular-nums;
	}

	dd.warn {
		color: #ffd166;
	}

	dd.bad-value {
		color: var(--discard);
	}

	.hint {
		margin: 0;
		font-size: 12px;
		color: var(--text-dim);
		line-height: 1.5;
	}

	.row {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}

	.secondary {
		padding: 10px 14px;
		border: 1px solid var(--border);
		border-radius: 10px;
		background: var(--surface-2);
		font-size: 13px;
		text-decoration: none;
		color: var(--text);
	}

	.secondary:disabled {
		opacity: 0.5;
		cursor: default;
	}
</style>
