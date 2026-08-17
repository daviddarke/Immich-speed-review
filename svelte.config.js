import adapter from '@sveltejs/adapter-node';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
export default {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter(),
		csrf: {
			// The app is LAN-only and only ever posts to itself, but it gets reached by
			// a mix of hostnames and IPs (localhost, 192.168.x.x, the machine's .local
			// name), and the default same-origin check rejects the ones that do not
			// match ORIGIN. Trust anything, since there is nothing cross-origin here.
			trustedOrigins: ['*']
		}
	}
};
