import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getMe } from '$lib/server/immich';
import { getStartupState } from '$lib/server/startup';
import { getStats } from '$lib/server/decisions';

/** GET /healthz -> used by the Docker healthcheck. 200 only if Immich answers. */
export const GET: RequestHandler = async () => {
	const startup = getStartupState();
	try {
		const me = await getMe();
		return json({
			ok: true,
			immich: me.email,
			ready: startup.ready,
			pendingSync: getStats().pendingSync
		});
	} catch (cause) {
		return json(
			{ ok: false, ready: false, error: (cause as Error).message },
			{ status: 503 }
		);
	}
};
