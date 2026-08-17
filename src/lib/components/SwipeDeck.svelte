<script lang="ts">
	import AssetCard from './AssetCard.svelte';
	import type { Decision, QueueItem } from '$lib/types';

	interface Props {
		items: QueueItem[];
		canUndo?: boolean;
		busy?: boolean;
		onDecide: (item: QueueItem, decision: Decision) => void;
		onSkip: (item: QueueItem) => void;
		onUndo: () => void;
	}

	let {
		items,
		canUndo = false,
		busy = false,
		onDecide,
		onSkip,
		onUndo
	}: Props = $props();

	/** Fraction of deck width a drag must cover to count as a decision. */
	const COMMIT_RATIO = 0.25;
	/** Or this much horizontal speed, in px/ms, for a flick. */
	const COMMIT_VELOCITY = 0.5;

	let deck = $state<HTMLDivElement | null>(null);
	let dx = $state(0);
	let dy = $state(0);
	let dragging = $state(false);
	/** Non-null while a card is animating off-screen. */
	let exiting = $state<Decision | 'skip' | null>(null);

	let pointerId: number | null = null;
	let startX = 0;
	let startY = 0;
	let startTime = 0;

	// Only the top three cards are rendered; anything deeper is invisible anyway.
	const visible = $derived(items.slice(0, 3));
	const top = $derived(items[0] ?? null);

	const reducedMotion =
		typeof window !== 'undefined' &&
		window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	const exitDuration = reducedMotion ? 120 : 280;

	/** -1..1, how far towards a decision the current drag has travelled. */
	const progress = $derived.by(() => {
		const width = deck?.clientWidth ?? 320;
		return Math.max(-1, Math.min(1, dx / (width * COMMIT_RATIO)));
	});

	function locked(): boolean {
		return busy || exiting !== null || !top;
	}

	function onPointerDown(event: PointerEvent) {
		if (locked() || pointerId !== null) return;
		// Ignore secondary mouse buttons.
		if (event.pointerType === 'mouse' && event.button !== 0) return;

		pointerId = event.pointerId;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		dragging = true;
		startX = event.clientX;
		startY = event.clientY;
		startTime = performance.now();
	}

	function onPointerMove(event: PointerEvent) {
		if (!dragging || event.pointerId !== pointerId) return;
		dx = event.clientX - startX;
		dy = event.clientY - startY;
	}

	function onPointerUp(event: PointerEvent) {
		if (!dragging || event.pointerId !== pointerId) return;
		dragging = false;
		pointerId = null;

		const width = deck?.clientWidth ?? 320;
		const elapsed = Math.max(1, performance.now() - startTime);
		const velocity = dx / elapsed;

		const farEnough = Math.abs(dx) > width * COMMIT_RATIO;
		const fastEnough = Math.abs(velocity) > COMMIT_VELOCITY && Math.abs(dx) > 40;

		if (farEnough || fastEnough) {
			commit(dx > 0 ? 'keep' : 'discard');
		} else {
			// Spring back.
			dx = 0;
			dy = 0;
		}
	}

	function onPointerCancel() {
		dragging = false;
		pointerId = null;
		dx = 0;
		dy = 0;
	}

	/** Animates the top card out, then reports the decision upwards. */
	function commit(action: Decision | 'skip') {
		const card = top;
		if (!card || exiting) return;

		exiting = action;
		const width = deck?.clientWidth ?? 320;

		if (action === 'skip') {
			dy = -(deck?.clientHeight ?? 480) * 1.2;
			dx = 0;
		} else {
			dx = (action === 'keep' ? 1 : -1) * width * 1.6;
			// Keep whatever vertical offset the drag had, so the arc looks natural.
		}

		setTimeout(() => {
			exiting = null;
			dx = 0;
			dy = 0;
			if (action === 'skip') onSkip(card);
			else onDecide(card, action);
		}, exitDuration);
	}

	/** Called by the parent for keyboard shortcuts, so buttons and keys animate alike. */
	export function trigger(action: Decision | 'skip') {
		if (locked()) return;
		commit(action);
	}

	const rotation = $derived(dx / 18);
	const transition = $derived(dragging ? 'none' : `transform ${exitDuration}ms cubic-bezier(.2,.7,.3,1)`);
</script>

<div class="wrap">
	<div class="deck" bind:this={deck}>
		{#if visible.length === 0}
			<div class="empty">
				<p>Nothing left to review here.</p>
			</div>
		{/if}

		{#each visible as item, depth (item.id)}
			{@const isTop = depth === 0}
			<div
				class="slot"
				style:z-index={visible.length - depth}
				style:transform={isTop
					? `translate3d(${dx}px, ${dy}px, 0) rotate(${rotation}deg)`
					: `translate3d(0, ${depth * 8}px, 0) scale(${1 - depth * 0.04})`}
				style:transition={isTop ? transition : 'transform 200ms ease'}
				style:opacity={isTop ? 1 : depth === 1 ? 0.85 : 0.5}
			>
				<AssetCard {item} active={isTop && exiting === null} />

				{#if isTop}
					<!-- Sits above the media so drags never fight native video controls. -->
					<div
						class="gesture"
						role="presentation"
						onpointerdown={onPointerDown}
						onpointermove={onPointerMove}
						onpointerup={onPointerUp}
						onpointercancel={onPointerCancel}
					></div>

					<div class="stamp keep" style:opacity={Math.max(0, progress)}>KEEP</div>
					<div class="stamp discard" style:opacity={Math.max(0, -progress)}>DISCARD</div>
					<div
						class="tint"
						style:background={progress > 0 ? 'var(--keep)' : 'var(--discard)'}
						style:opacity={Math.abs(progress) * 0.18}
					></div>
				{/if}
			</div>
		{/each}
	</div>

	<div class="actions">
		<button
			class="action discard"
			disabled={locked()}
			onclick={() => trigger('discard')}
			aria-keyshortcuts="ArrowLeft"
		>
			Discard
		</button>
		<button class="action ghost" disabled={!canUndo || busy} onclick={onUndo} aria-keyshortcuts="u">
			Undo
		</button>
		<button
			class="action ghost"
			disabled={locked()}
			onclick={() => trigger('skip')}
			aria-keyshortcuts="ArrowUp"
		>
			Skip
		</button>
		<button
			class="action keep"
			disabled={locked()}
			onclick={() => trigger('keep')}
			aria-keyshortcuts="ArrowRight"
		>
			Keep
		</button>
	</div>
</div>

<style>
	.wrap {
		display: grid;
		grid-template-rows: 1fr auto;
		gap: 12px;
		min-height: 0;
		height: 100%;
	}

	.deck {
		position: relative;
		min-height: 0;
		border-radius: var(--radius);
	}

	.slot {
		position: absolute;
		inset: 0;
		will-change: transform;
	}

	.gesture {
		position: absolute;
		inset: 0;
		z-index: 5;
		/* Own every touch in this area so the page never scrolls mid-swipe. */
		touch-action: none;
		cursor: grab;
	}

	.gesture:active {
		cursor: grabbing;
	}

	.tint {
		position: absolute;
		inset: 0;
		z-index: 3;
		border-radius: var(--radius);
		pointer-events: none;
	}

	.stamp {
		position: absolute;
		top: 24px;
		z-index: 4;
		padding: 6px 14px;
		border: 3px solid currentColor;
		border-radius: 8px;
		font-size: clamp(18px, 5vw, 28px);
		font-weight: 800;
		letter-spacing: 0.08em;
		pointer-events: none;
	}

	.stamp.keep {
		left: 20px;
		color: var(--keep);
		transform: rotate(-12deg);
	}

	.stamp.discard {
		right: 20px;
		color: var(--discard);
		transform: rotate(12deg);
	}

	.empty {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		border: 1px dashed var(--border);
		border-radius: var(--radius);
		color: var(--text-dim);
	}

	.actions {
		display: grid;
		grid-template-columns: 1.3fr 1fr 1fr 1.3fr;
		gap: 8px;
	}

	.action {
		padding: 14px 8px;
		border: 1px solid var(--border);
		border-radius: 12px;
		background: var(--surface-2);
		font-weight: 600;
		font-size: 15px;
		transition:
			background 120ms ease,
			opacity 120ms ease;
	}

	.action:disabled {
		opacity: 0.4;
		cursor: default;
	}

	.action.keep:not(:disabled) {
		background: color-mix(in srgb, var(--keep) 22%, var(--surface-2));
		border-color: color-mix(in srgb, var(--keep) 45%, var(--border));
	}

	.action.discard:not(:disabled) {
		background: color-mix(in srgb, var(--discard) 22%, var(--surface-2));
		border-color: color-mix(in srgb, var(--discard) 45%, var(--border));
	}

	@media (hover: hover) {
		.action:not(:disabled):hover {
			background: var(--border);
		}
	}
</style>
