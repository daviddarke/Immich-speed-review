<script lang="ts">
	let { children } = $props();
</script>

{@render children()}

<style>
	:global(:root) {
		--bg: #0b0d10;
		--surface: #15181d;
		--surface-2: #1e222a;
		--border: #2a2f39;
		--text: #e8eaed;
		--text-dim: #98a0ad;
		--keep: #2fbf71;
		--discard: #ef4d5a;
		--accent: #4c8dff;
		--radius: 16px;

		color-scheme: dark;
		font-family:
			system-ui,
			-apple-system,
			'Segoe UI',
			sans-serif;
	}

	:global(*),
	:global(*::before),
	:global(*::after) {
		box-sizing: border-box;
	}

	:global(html),
	:global(body) {
		margin: 0;
		height: 100%;
		background: var(--bg);
		color: var(--text);
		/* Stop iOS rubber-banding fighting the swipe gesture. */
		overscroll-behavior: none;
	}

	:global(body) {
		-webkit-tap-highlight-color: transparent;
	}

	:global(button) {
		font: inherit;
		color: inherit;
		cursor: pointer;
	}

	:global(a) {
		color: var(--accent);
	}
</style>
