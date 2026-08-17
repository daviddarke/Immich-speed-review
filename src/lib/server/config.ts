import { env } from '$env/dynamic/private';

/**
 * Environment config.
 *
 * Resolved lazily and memoised, NOT at module scope: `vite build` imports every
 * server module to analyse it, so validating at import time would make the build
 * require a populated .env. First actual use is where a misconfiguration should
 * surface, and it surfaces loudly.
 */

export interface Config {
	/** Immich origin, no trailing slash, no /api suffix. */
	immichUrl: string;
	immichApiKey: string;
	dbPath: string;
	keepTag: string;
	discardTag: string;
}

function required(name: string): string {
	const value = env[name]?.trim();
	if (!value) {
		throw new Error(
			`Missing required environment variable ${name}. Copy .env.example to .env and fill it in.`
		);
	}
	return value;
}

/** Strips trailing slashes and a trailing /api, which is the easy mistake to make. */
function normaliseBaseUrl(raw: string): string {
	let url = raw.trim().replace(/\/+$/, '');
	if (url.endsWith('/api')) url = url.slice(0, -4);
	if (!/^https?:\/\//.test(url)) {
		throw new Error(`IMMICH_URL must start with http:// or https:// (got "${raw}")`);
	}
	return url;
}

let cached: Config | null = null;

export function getConfig(): Config {
	if (cached) return cached;
	cached = {
		immichUrl: normaliseBaseUrl(required('IMMICH_URL')),
		immichApiKey: required('IMMICH_API_KEY'),
		dbPath: env.REVIEW_DB_PATH?.trim() || './data/review.db',
		keepTag: env.REVIEW_KEEP_TAG?.trim() || 'Review/Keep',
		discardTag: env.REVIEW_DISCARD_TAG?.trim() || 'Review/Discard'
	};
	return cached;
}

/** Base for all API calls, e.g. "http://immich:2283/api". */
export function immichApiBase(): string {
	return `${getConfig().immichUrl}/api`;
}
