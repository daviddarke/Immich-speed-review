import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [sveltekit()],
	server: {
		// Bind all interfaces so the dev server is reachable from a phone on the LAN.
		host: true,
		port: 5173
	}
});
