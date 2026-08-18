/**
 * A fake Immich server implementing exactly the endpoints immich-review uses,
 * with request and response shapes taken from the Immich v3.1.0 OpenAPI spec.
 *
 * It lets the test suites exercise the real app end to end — queue paging,
 * decision recording, the background flusher, undo, resync, media proxying with
 * Range — without needing a live Immich instance.
 *
 * IMPORTANT: passing these tests proves the app is internally consistent and
 * matches the published spec. It does NOT prove your Immich server behaves the
 * same way. See the contract checks in README.md for that.
 *
 * Run standalone with: node test/mock-immich.mjs [port]
 */
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const PORT = Number(process.argv[2] || 2999);
export const API_KEY = 'test-key';
const ASSET_COUNT = 250;

/* ------------------------------------------------------------------- state */

const tags = new Map(); // tagId -> TagResponseDto
const assetTags = new Map(); // assetId -> Set<tagId>
let requestLog = [];

function makeTag(value, parentId = null) {
	const id = randomUUID();
	const name = value.includes('/') ? value.slice(value.lastIndexOf('/') + 1) : value;
	const tag = {
		id,
		name,
		value,
		parentId,
		color: '#ffffff',
		createdAt: new Date(0).toISOString(),
		updatedAt: new Date(0).toISOString()
	};
	tags.set(id, tag);
	return tag;
}

// 250 assets, every 5th a video, dates ascending from 2019-01-01 one day apart.
const assets = Array.from({ length: ASSET_COUNT }, (_, i) => {
	const isVideo = i % 5 === 4;
	const taken = new Date(Date.UTC(2019, 0, 1 + i)).toISOString();
	return {
		// Deterministic, so restarting the mock keeps the same library. A real Immich
		// restart does not regenerate asset ids, and the resilience tests depend on
		// that being true here too.
		id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
		type: isVideo ? 'VIDEO' : 'IMAGE',
		originalFileName: isVideo ? `VID_${1000 + i}.mp4` : `IMG_${1000 + i}.jpg`,
		fileCreatedAt: taken,
		fileModifiedAt: taken,
		localDateTime: taken,
		createdAt: taken,
		updatedAt: taken,
		// Milliseconds (null for images) is what the current spec documents, but
		// older Immich releases returned "H:MM:SS.mmm" and users are still on them.
		// Asset 9 keeps that legacy shape so both parse paths are exercised.
		duration: isVideo ? (i === 9 ? '0:00:12.480' : 12_480) : null,
		width: 4032,
		height: 3024,
		checksum: `sum${i}`,
		thumbhash: 'AAAAAA',
		isFavorite: i % 17 === 0,
		isTrashed: false,
		isArchived: false,
		isOffline: false,
		isEdited: false,
		hasMetadata: true,
		ownerId: 'user-1',
		originalPath: `/library/IMG_${1000 + i}.jpg`,
		visibility: 'timeline',
		exifInfo: {
			make: i % 2 ? 'Apple' : 'Canon',
			model: i % 2 ? 'Apple iPhone 13' : 'Canon EOS R6',
			fileSizeInByte: 2_500_000 + i * 1000,
			city: i % 3 ? 'Bristol' : 'Bath',
			country: 'United Kingdom',
			dateTimeOriginal: taken
		}
	};
});

const byId = new Map(assets.map((asset) => [asset.id, asset]));

/* ------------------------------------------------------------------ helpers */

function json(res, status, body) {
	res.writeHead(status, { 'content-type': 'application/json' });
	res.end(JSON.stringify(body));
}

function readBody(req) {
	return new Promise((resolve, reject) => {
		let data = '';
		req.on('data', (chunk) => (data += chunk));
		req.on('end', () => {
			try {
				resolve(data ? JSON.parse(data) : {});
			} catch (error) {
				reject(error);
			}
		});
		req.on('error', reject);
	});
}

/**
 * A real, decodable 64x48 JPEG, so the proxy has genuine image bytes to stream.
 *
 * It must actually decode: a header-only stub still returns 200 and satisfies the
 * API tests, but a browser fires `error` rather than `load`, so the card never
 * reaches its `loaded` state and the image stays at `opacity: 0`. That looked
 * exactly like a broken media proxy during manual checks.
 */
const JPEG = Buffer.from(
		'/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKAC' +
		'AAQAAAABAAAAQKADAAQAAAABAAAAMAAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZ' +
		'jwCyBOmACZjs+EJ+/8AAEQgAMABAAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIB' +
		'AwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNE' +
		'RUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfI' +
		'ycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIB' +
		'AgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpD' +
		'REVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXG' +
		'x8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMABAQEBAQEBgQEBgkGBgYJDAkJCQkMDwwMDAwMDxIPDw8PDw8S' +
		'EhISEhISEhUVFRUVFRkZGRkZHBwcHBwcHBwcHP/bAEMBBAUFBwcHDAcHDB0UEBQdHR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0d' +
		'HR0dHR0dHR0dHR0dHR0dHR0dHR0dHR0dHf/dAAQABP/aAAwDAQACEQMRAD8A8Pjt6ux2/tV+O3q7Hb+1fcV654eDxJnx2/tV' +
		'2O3q/Hb+1XY7evn69c+zweJM9Lf2q7Hb+1X47f2q7Hb+1fP1659lg8TsZ8dv7VdS39qvx29XY7f2r5+vXPs8HiT/0OHjt/ar' +
		'sdvWhHb+1XI7f2r2cRXPzvB4koR2/tVyO39q0I7eriW/tXz1eufZ4PE7FCO3q5Hb+1aEdv7Vcjt/avn69c+yweJKEdv7Vcjt' +
		'60Et/arkdv7V8/Xrn2eDxJ//0Vjt/arkdv7VoR2/tV2O39qxr1z8TweJM+O3q5Hb+1aEdv7Vdjt6+exFc+yweJ2M+O39quR2' +
		'9aEdv7Vdjt/avnq9c+zweJM+O39quR2/tWhHb1djt/avn69c+zweJ2P/2Q==',
	'base64'
);

/** 1MB standing in for a video, enough to exercise Range handling. */
const VIDEO = Buffer.alloc(1024 * 1024, 0);

function matches(asset, search) {
	if (search.type && asset.type !== search.type) return false;
	if (search.visibility && asset.visibility !== search.visibility) return false;
	if (search.isFavorite !== undefined && asset.isFavorite !== search.isFavorite) return false;
	if (search.takenAfter && asset.localDateTime < search.takenAfter) return false;
	if (search.takenBefore && asset.localDateTime > search.takenBefore) return false;
	if (search.make && asset.exifInfo.make !== search.make) return false;
	if (search.model && asset.exifInfo.model !== search.model) return false;
	if (search.city && asset.exifInfo.city !== search.city) return false;
	if (search.country && asset.exifInfo.country !== search.country) return false;
	if (search.tagIds?.length) {
		const owned = assetTags.get(asset.id);
		if (!owned || !search.tagIds.some((id) => owned.has(id))) return false;
	}
	if (!search.withDeleted && asset.isTrashed) return false;
	return true;
}

function runSearch(search) {
	const size = Math.min(search.size ?? 250, 1000);
	const page = Math.max(1, search.page ?? 1);

	const hits = assets.filter((asset) => matches(asset, search));
	hits.sort((a, b) =>
		search.order === 'desc'
			? b.localDateTime.localeCompare(a.localDateTime)
			: a.localDateTime.localeCompare(b.localDateTime)
	);

	const start = (page - 1) * size;
	const items = hits.slice(start, start + size).map((asset) => {
		const owned = [...(assetTags.get(asset.id) ?? [])].map((id) => tags.get(id));
		const copy = { ...asset, tags: owned };
		if (!search.withExif) delete copy.exifInfo;
		return copy;
	});

	return {
		/*
		 * `total` is the number of items in THIS PAGE, not the number of matches.
		 *
		 * That contradicts the spec, which describes it as "Total number of
		 * matching assets" -- but it is what a real Immich v3.1.0 returns, verified
		 * directly: size=1 -> total=1, size=100 -> total=100, against a library of
		 * 55,226. Reproducing the spec here instead of reality is what let the app
		 * ship a progress readout that said "100 left of 100" for a library of
		 * thousands. /search/statistics is the only source of a real total.
		 */
		total: items.length,
		count: items.length,
		items,
		nextPage: start + size < hits.length ? String(page + 1) : null
	};
}

/* ------------------------------------------------------------------- server */

const server = createServer(async (req, res) => {
	const path = new URL(req.url, `http://localhost:${PORT}`).pathname;
	requestLog.push(`${req.method} ${path}`);

	if (req.headers['x-api-key'] !== API_KEY) {
		return json(res, 401, { message: 'Invalid API key' });
	}

	if (path === '/api/users/me' && req.method === 'GET') {
		return json(res, 200, { id: 'user-1', email: 'test@example.com', name: 'Test' });
	}

	if (path === '/api/tags' && req.method === 'GET') {
		return json(res, 200, [...tags.values()]);
	}

	// PUT /api/tags — upsert by full path, creating parents as Immich does.
	if (path === '/api/tags' && req.method === 'PUT') {
		const body = await readBody(req);
		const touched = [];
		for (const value of body.tags ?? []) {
			let parentId = null;
			let soFar = '';
			for (const segment of value.split('/')) {
				soFar = soFar ? `${soFar}/${segment}` : segment;
				let existing = [...tags.values()].find((tag) => tag.value === soFar);
				existing ??= makeTag(soFar, parentId);
				parentId = existing.id;
				if (soFar === value) touched.push(existing);
			}
		}
		return json(res, 200, touched);
	}

	// PUT | DELETE /api/tags/{id}/assets
	const tagAssetsMatch = path.match(/^\/api\/tags\/([^/]+)\/assets$/);
	if (tagAssetsMatch) {
		const tagId = tagAssetsMatch[1];
		// A dead tag id is a 4xx, which is what drives the app's cache invalidation.
		if (!tags.has(tagId)) return json(res, 400, { message: 'Unknown tag' });

		const body = await readBody(req);
		const results = (body.ids ?? []).map((id) => {
			if (!byId.has(id)) return { id, success: false, error: 'no_permission' };
			if (req.method === 'PUT') {
				if (!assetTags.has(id)) assetTags.set(id, new Set());
				assetTags.get(id).add(tagId);
			} else {
				assetTags.get(id)?.delete(tagId);
			}
			return { id, success: true };
		});
		return json(res, 200, results);
	}

	if (path === '/api/search/metadata' && req.method === 'POST') {
		const search = await readBody(req);
		return json(res, 200, {
			assets: runSearch(search),
			albums: { total: 0, count: 0, items: [], facets: [] }
		});
	}

	if (path === '/api/search/statistics' && req.method === 'POST') {
		const search = await readBody(req);
		return json(res, 200, { total: assets.filter((asset) => matches(asset, search)).length });
	}

	const thumbMatch = path.match(/^\/api\/assets\/([^/]+)\/thumbnail$/);
	if (thumbMatch && req.method === 'GET') {
		if (!byId.has(thumbMatch[1])) return json(res, 404, { message: 'Not found' });
		res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': JPEG.length });
		return res.end(JPEG);
	}

	const videoMatch = path.match(/^\/api\/assets\/([^/]+)\/video\/playback$/);
	if (videoMatch && req.method === 'GET') {
		if (!byId.has(videoMatch[1])) return json(res, 404, { message: 'Not found' });
		const range = req.headers.range;
		if (range) {
			const [, startRaw, endRaw] = range.match(/bytes=(\d*)-(\d*)/) ?? [];
			const start = Number(startRaw || 0);
			const end = endRaw ? Number(endRaw) : VIDEO.length - 1;
			const chunk = VIDEO.subarray(start, end + 1);
			res.writeHead(206, {
				'content-type': 'video/mp4',
				'accept-ranges': 'bytes',
				'content-range': `bytes ${start}-${end}/${VIDEO.length}`,
				'content-length': chunk.length
			});
			return res.end(chunk);
		}
		res.writeHead(200, {
			'content-type': 'video/mp4',
			'accept-ranges': 'bytes',
			'content-length': VIDEO.length
		});
		return res.end(VIDEO);
	}

	/* Test-only introspection, not part of the Immich API. */

	if (path === '/__state' && req.method === 'GET') {
		const byTag = {};
		for (const [assetId, set] of assetTags) {
			for (const tagId of set) {
				const value = tags.get(tagId)?.value ?? tagId;
				(byTag[value] ??= []).push(assetId);
			}
		}
		return json(res, 200, {
			assetCount: assets.length,
			tags: [...tags.values()].map((tag) => tag.value),
			tagged: Object.fromEntries(Object.entries(byTag).map(([k, v]) => [k, v.length])),
			taggedIds: byTag,
			// Proves the app never issues a destructive call.
			destructiveCalls: requestLog.filter((line) => /^DELETE \/api\/assets/.test(line)),
			requests: requestLog.length
		});
	}

	if (path === '/__reset-log' && req.method === 'POST') {
		requestLog = [];
		return json(res, 200, { ok: true });
	}

	json(res, 404, { message: `No mock route for ${req.method} ${path}` });
});

server.listen(PORT, '127.0.0.1', () => {
	console.log(`mock immich on http://127.0.0.1:${PORT} (${ASSET_COUNT} assets)`);
});
