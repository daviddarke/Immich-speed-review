/**
 * Shared test plumbing: assertions, and starting/stopping the app and the mock
 * Immich as child processes.
 *
 * The harness synthesises the app's environment itself rather than reading a
 * .env file, so the suites are self-contained and cannot accidentally run
 * against a real Immich instance.
 */
import { spawn } from 'node:child_process';
import { rmSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const TMP = `${ROOT}/test/.tmp`;
export const DB_PATH = `${TMP}/review.db`;

export const MOCK_PORT = Number(process.env.MOCK_PORT || 2999);
export const APP_PORT = Number(process.env.APP_PORT || 3999);
export const MOCK = `http://127.0.0.1:${MOCK_PORT}`;
export const APP = `http://127.0.0.1:${APP_PORT}`;
export const API_KEY = 'test-key';

/* --------------------------------------------------------------- assertions */

let failures = 0;
let passes = 0;

export function check(label, expected, actual) {
	const ok = JSON.stringify(expected) === JSON.stringify(actual);
	report(
		ok,
		label,
		ok ? '' : `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
	);
}

export function checkTrue(label, ok, detail = '') {
	report(Boolean(ok), label, detail);
}

function report(ok, label, detail) {
	if (ok) passes += 1;
	else failures += 1;
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${!ok && detail ? `  — ${detail}` : ''}`);
}

export function fail(label, detail) {
	report(false, label, detail);
}

export const tally = () => ({ passes, failures });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(fn, timeoutMs = 20_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			if (await fn()) return true;
		} catch {
			/* keep waiting */
		}
		await sleep(250);
	}
	return false;
}

/* ----------------------------------------------------------- process control */

let appProc = null;
let mockProc = null;
let appLog = '';

export const getAppLog = () => appLog;

/** Wipes the whole temp dir so a suite always starts from a known state. */
export function resetIndex() {
	rmSync(TMP, { recursive: true, force: true });
	mkdirSync(TMP, { recursive: true });
}

/** Removes only the database files — used to prove the cache is disposable. */
export function deleteIndexFile() {
	for (const suffix of ['', '-wal', '-shm']) rmSync(`${DB_PATH}${suffix}`, { force: true });
}

export async function startApp() {
	appLog = '';
	appProc = spawn('node', [`${ROOT}/build`], {
		env: {
			...process.env,
			IMMICH_URL: MOCK,
			IMMICH_API_KEY: API_KEY,
			REVIEW_DB_PATH: DB_PATH,
			PORT: String(APP_PORT),
			ORIGIN: APP
		},
		stdio: ['ignore', 'pipe', 'pipe']
	});
	appProc.stdout.on('data', (d) => (appLog += d));
	appProc.stderr.on('data', (d) => (appLog += d));

	const up = await waitFor(async () => (await fetch(`${APP}/healthz`)).ok);
	if (!up) {
		throw new Error(
			`app never became healthy on ${APP}. Did you run "npm run build"?\n--- app log ---\n${appLog}`
		);
	}
}

export function stopApp() {
	appProc?.kill('SIGKILL');
	appProc = null;
}

export async function startMock() {
	mockProc = spawn('node', [`${ROOT}/test/mock-immich.mjs`, String(MOCK_PORT)], {
		stdio: 'ignore'
	});
	const up = await waitFor(
		async () => (await fetch(`${MOCK}/api/users/me`, { headers: { 'x-api-key': API_KEY } })).ok
	);
	if (!up) throw new Error(`mock immich never came up on ${MOCK}`);
}

export function stopMock() {
	mockProc?.kill('SIGKILL');
	mockProc = null;
}

export function stopAll() {
	stopApp();
	stopMock();
}

/* ------------------------------------------------------------- app/mock API */

export const appPost = (path, body) =>
	fetch(`${APP}${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body ?? {})
	});

export const stats = () =>
	fetch(`${APP}/api/stats`)
		.then((r) => r.json())
		.then((b) => b.stats);

export const mockState = () =>
	fetch(`${MOCK}/__state`, { headers: { 'x-api-key': API_KEY } }).then((r) => r.json());

export const decide = (assetId, decision) => appPost('/api/decide', { assetId, decision });

export async function queueBatch(filter = {}, page = 1, want = 30) {
	const response = await appPost('/api/queue', { filter, page, want });
	if (!response.ok) throw new Error(`queue ${response.status}: ${await response.text()}`);
	return response.json();
}

/** The filter's real counts, from /api/progress (three statistics calls). */
export async function progressFor(filter = {}) {
	const response = await appPost('/api/progress', { filter });
	if (!response.ok) throw new Error(`progress ${response.status}: ${await response.text()}`);
	return response.json();
}

export async function queueIds(count, filter = {}) {
	const batch = await queueBatch(filter);
	return batch.items.slice(0, count).map((item) => item.id);
}
