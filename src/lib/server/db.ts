import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { getConfig } from './config';

/**
 * The local decision index.
 *
 * This database is DISPOSABLE by design. The Immich tags (Review/Keep and
 * Review/Discard) are the source of truth; everything here is a cache that
 * exists for one reason: Immich's search API exposes `tagIds` as a positive
 * filter only, with no "NOT tagged X" predicate. Building the un-reviewed queue
 * therefore means subtracting already-decided IDs locally, and that subtraction
 * needs to be fast on a large library.
 *
 * Deleting the file is a supported operation. On next start, resync() rebuilds
 * it from the tags.
 *
 * Opened lazily, because `vite build` imports every server module to analyse it
 * and must not create a database as a side effect.
 */

const SCHEMA_VERSION = 1;

let instance: Database.Database | null = null;

function open(): Database.Database {
	const path = resolve(getConfig().dbPath);
	mkdirSync(dirname(path), { recursive: true });

	const database = new Database(path);
	// WAL keeps reads from blocking the flusher's writes.
	database.pragma('journal_mode = WAL');
	database.pragma('synchronous = NORMAL');
	database.pragma('foreign_keys = ON');

	database.exec(`
		CREATE TABLE IF NOT EXISTS decisions (
			asset_id   TEXT PRIMARY KEY,
			decision   TEXT NOT NULL CHECK (decision IN ('keep','discard')),
			decided_at INTEGER NOT NULL,
			-- 0 = the tag has not been written to Immich yet.
			synced     INTEGER NOT NULL DEFAULT 0,
			-- Failed flush attempts; used to stop retrying an asset forever
			-- (e.g. one deleted out from under us in Immich).
			attempts   INTEGER NOT NULL DEFAULT 0
		);

		CREATE INDEX IF NOT EXISTS decisions_unsynced
			ON decisions(decision, decided_at) WHERE synced = 0;

		CREATE TABLE IF NOT EXISTS meta (
			key   TEXT PRIMARY KEY,
			value TEXT NOT NULL
		);
	`);

	database
		.prepare(
			'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
		)
		.run('schema_version', String(SCHEMA_VERSION));

	console.log(`[db] using ${path}`);
	return database;
}

export function getDb(): Database.Database {
	instance ??= open();
	return instance;
}

/* -------------------------------------------------------------------------- */
/* meta helpers                                                               */
/* -------------------------------------------------------------------------- */

export function getMeta(key: string): string | null {
	const row = getDb()
		.prepare<[string], { value: string }>('SELECT value FROM meta WHERE key = ?')
		.get(key);
	return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
	getDb()
		.prepare<[string, string]>(
			'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
		)
		.run(key, value);
}
