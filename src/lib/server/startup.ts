import { getMe } from './immich';
import { initialiseDecisions } from './decisions';
import { getReviewTags } from './tags';
import { getConfig } from './config';

/**
 * One-time startup: confirm we can reach Immich, make sure the review tags
 * exist, and rebuild the local index if it is missing or stale.
 *
 * Triggered from the `init` hook in hooks.server.ts rather than at module scope,
 * because `vite build` imports server modules to analyse them and must not open
 * a database or call Immich as a side effect.
 *
 * Not awaited by the init hook either: a first-run resync over a large library
 * takes a while, and it is better to bind the port and serve the UI (which can
 * then report progress) than to look hung. Routes that need a consistent index
 * call `ensureReady()`.
 */

export interface StartupState {
	ready: boolean;
	error: string | null;
	immichUser: string | null;
}

const state: StartupState = { ready: false, error: null, immichUser: null };

let startupPromise: Promise<void> | null = null;

async function startup(): Promise<void> {
	const { immichUrl } = getConfig();
	console.log(`[startup] connecting to Immich at ${immichUrl}`);

	const me = await getMe();
	state.immichUser = me.email;
	console.log(`[startup] authenticated as ${me.email}`);

	const tags = await getReviewTags();
	console.log(`[startup] tags ready: "${tags.keep.value}" and "${tags.discard.value}"`);

	await initialiseDecisions(me.id);
	state.ready = true;
	state.error = null;
	console.log('[startup] decision index ready');
}

/** Starts (or restarts, after a failure) the startup sequence. */
function begin(): Promise<void> {
	state.error = null;
	startupPromise = startup().catch((error: Error) => {
		state.error = error.message;
		// Clear so the next ensureReady() retries; Immich may simply have been
		// booting more slowly than this app.
		startupPromise = null;
		throw error;
	});
	return startupPromise;
}

/** Fire-and-forget kick from the init hook. Errors surface via /api/stats. */
export function beginStartup(): void {
	if (startupPromise || state.ready) return;
	begin().catch((error: Error) => {
		console.error('[startup] failed', error);
	});
}

/** Awaits startup, retrying once if a previous attempt failed. */
export async function ensureReady(): Promise<void> {
	if (state.ready) return;
	await (startupPromise ?? begin());
}

export function getStartupState(): StartupState {
	return { ...state };
}
