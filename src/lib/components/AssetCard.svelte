<script lang="ts">
	import type { QueueItem } from '$lib/types';

	interface Props {
		item: QueueItem;
		/** Only the top card is interactive and only it plays video. */
		active?: boolean;
	}

	let { item, active = false }: Props = $props();

	let video = $state<HTMLVideoElement | null>(null);
	let loaded = $state(false);

	const isVideo = $derived(item.type === 'VIDEO');
	const previewUrl = $derived(`/media/${item.id}/preview?size=preview`);
	const videoUrl = $derived(`/media/${item.id}/video`);

	// Play only while this card is on top; reset on the way out so the next time it
	// appears (after an undo) it starts from the beginning.
	$effect(() => {
		const element = video;
		if (!element) return;
		if (active) {
			element.play().catch(() => {
				/* autoplay can be refused; the poster still shows */
			});
		} else {
			element.pause();
			element.currentTime = 0;
		}
	});

	function formatDate(iso: string): string {
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return iso;
		return date.toLocaleDateString(undefined, {
			day: 'numeric',
			month: 'short',
			year: 'numeric'
		});
	}

	function formatDuration(seconds: number | null): string | null {
		if (!seconds) return null;
		const minutes = Math.floor(seconds / 60);
		const remainder = Math.floor(seconds % 60);
		return `${minutes}:${String(remainder).padStart(2, '0')}`;
	}

	function formatSize(bytes: number | null): string | null {
		if (!bytes) return null;
		const mb = bytes / 1024 / 1024;
		return mb >= 1 ? `${mb.toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
	}

	const meta = $derived(
		[formatDate(item.takenAt), formatDuration(item.durationSeconds), item.camera, item.place]
			.filter(Boolean)
			.join(' · ')
	);
</script>

<div class="card" class:loaded>
	{#if isVideo}
		<!-- Muted + playsinline so mobile browsers allow autoplay. -->
		<video
			bind:this={video}
			src={videoUrl}
			poster={previewUrl}
			muted
			loop
			playsinline
			preload={active ? 'auto' : 'none'}
			onloadeddata={() => (loaded = true)}
		></video>
		<div class="badge">▶ {formatDuration(item.durationSeconds) ?? 'Video'}</div>
	{:else}
		<img
			src={previewUrl}
			alt={item.fileName}
			draggable="false"
			decoding="async"
			onload={() => (loaded = true)}
		/>
	{/if}

	{#if item.isFavorite}
		<div class="badge favourite" title="Favourited in Immich">★</div>
	{/if}

	<div class="info">
		<div class="filename">{item.fileName}</div>
		<div class="meta">
			{meta}{#if formatSize(item.sizeBytes)} · {formatSize(item.sizeBytes)}{/if}
		</div>
	</div>
</div>

<style>
	.card {
		position: absolute;
		inset: 0;
		border-radius: var(--radius);
		overflow: hidden;
		background: var(--surface);
		box-shadow: 0 12px 40px rgb(0 0 0 / 0.45);
		display: grid;
		/* Prevent the browser's own image drag/pan from stealing the gesture. */
		user-select: none;
		-webkit-user-select: none;
		touch-action: none;
	}

	img,
	video {
		grid-area: 1 / 1;
		width: 100%;
		height: 100%;
		object-fit: contain;
		background: #000;
		opacity: 0;
		transition: opacity 200ms ease;
		pointer-events: none;
	}

	.card.loaded img,
	.card.loaded video {
		opacity: 1;
	}

	.badge {
		position: absolute;
		top: 12px;
		left: 12px;
		padding: 4px 10px;
		border-radius: 999px;
		background: rgb(0 0 0 / 0.6);
		backdrop-filter: blur(8px);
		font-size: 12px;
		font-variant-numeric: tabular-nums;
	}

	.badge.favourite {
		left: auto;
		right: 12px;
		color: #ffd166;
	}

	.info {
		position: absolute;
		inset: auto 0 0 0;
		padding: 28px 16px 14px;
		background: linear-gradient(to top, rgb(0 0 0 / 0.85), transparent);
		pointer-events: none;
	}

	.filename {
		font-size: 14px;
		font-weight: 600;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.meta {
		margin-top: 2px;
		font-size: 12px;
		color: var(--text-dim);
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
</style>
