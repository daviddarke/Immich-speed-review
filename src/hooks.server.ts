import type { ServerInit } from '@sveltejs/kit';
import { beginStartup } from '$lib/server/startup';

/**
 * Runs once before the first request. Using `init` rather than module-scope side
 * effects keeps `vite build` from connecting to Immich or creating a database
 * while it analyses the server bundle.
 */
export const init: ServerInit = () => {
	beginStartup();
};
