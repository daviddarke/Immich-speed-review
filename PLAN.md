# Plan and status

Living document. Updated whenever the code changes — see the doc-sync rule in [CLAUDE.md](./CLAUDE.md).

Last updated: 2026-08-17

## Goal

A fast, phone-friendly way to triage a large Immich library: one asset at a time, swipe right to keep, left to discard. Runs on the same host as Immich, reachable over the LAN, and uses the Immich API for essentially all state so nothing important lives only in this app.

## Phase status

| Phase | State |
|---|---|
| **1 — the review process** | Complete, 57 automated checks passing against a mock Immich |
| **2 — a good filtering system** | Not started |
| **3 — package as a Docker image** | Not started |

### Outstanding before Phase 1 is truly signed off

1. **Verify against a real Immich server.** Everything so far ran against `test/mock-immich.mjs`, built from the v3.1.0 OpenAPI spec. The shapes are right; a real instance may still differ. The contract checks in README.md settle it and need a real `IMMICH_URL` and API key.
2. **Verify the deck in a browser.** The gesture handling, video playback and seeking have not been seen rendered. The logic is exercised through the API but nobody has looked at it.

## Decisions taken

| Question | Decision | Why |
|---|---|---|
| What does discard do? | Applies a `Review/Discard` tag. Never trashes, never deletes. | Zero risk. Deleting stays a deliberate manual step in Immich's own UI. |
| Where does review state live? | Two Immich tags, `Review/Keep` and `Review/Discard`. | Source of truth, visible in Immich, survives this app entirely. |
| Local cache? | A SQLite index, treated as **disposable** — rebuildable from the tags at any time. | Immich search has no "NOT tagged X" predicate, so the un-reviewed queue needs local subtraction. Being derived means it is never load-bearing. |
| Stack | SvelteKit fullstack, `adapter-node`. | One process, one image, good touch story, same framework Immich itself uses. |
| Access | LAN-only, one API key in `.env`, no login. | Homelab behind a router. Anyone who reaches the port can review. |
| Media | Images and videos. | Videos stream through the proxy with `Range` forwarded. |

### The constraint that shaped the design

Immich's `MetadataSearchDto` exposes `tagIds` as a **positive** filter only. There is no way to ask for "assets not tagged X". Consequences:

- The un-reviewed queue cannot be one query. The app pages through the filter and subtracts locally.
- That subtraction wants an index, hence SQLite.
- The index must be rebuildable, or it becomes load-bearing state outside Immich. `resync()` reads both tags back and rewrites it; a test deletes the file and asserts the rebuild.

Rejected alternatives: using the star `rating` field to mean "reviewed" (works — `rating: null` finds unrated — but hijacks a user-facing field, and `-1` is invalid as of v3); using album membership (`isNotInAlbum` means "in no album at all", so anything already in an album would never be reviewed).

## API reference

Verified against the Immich **v3.1.0** OpenAPI spec. Base path `/api`, auth via the `x-api-key` header.

| Purpose | Call |
|---|---|
| Ensure the tags exist | `PUT /api/tags` — `{ tags: ["Review/Keep", "Review/Discard"] }` (idempotent; `/` nests) |
| List tags | `GET /api/tags` |
| Apply a tag | `PUT /api/tags/{id}/assets` — `{ ids: [...] }` |
| Remove a tag | `DELETE /api/tags/{id}/assets` — `{ ids: [...] }` |
| Build the queue / rebuild the index | `POST /api/search/metadata` — `MetadataSearchDto` |
| Filter total | `POST /api/search/statistics` |
| Image | `GET /api/assets/{id}/thumbnail?size=preview` (`thumbnail`, `preview`, `fullsize`, `original`) |
| Video | `GET /api/assets/{id}/video/playback` |
| Health | `GET /api/users/me` |

Useful `MetadataSearchDto` fields, which drive Phase 2: `takenAfter`, `takenBefore`, `createdAfter/Before`, `updatedAfter/Before`, `type`, `visibility` (`timeline`/`archive`/`hidden`/`locked`), `isFavorite`, `isNotInAlbum`, `isMotion`, `isOffline`, `albumIds`, `personIds`, `tagIds`, `rating` (1–5, or `null` for unrated), `make`, `model`, `lensModel`, `city`, `state`, `country`, `originalFileName`, `ocr`, `withExif`, `withPeople`, `withStacked`, `withDeleted`, `order`, `page`, `size` (**max 1000**).

Two behaviours relied on: `withDeleted` defaults false, so trashed assets never appear in the queue; and `AssetResponseDto.tags` is populated on search results in practice but is **not** in the spec's `required` list, so it is treated as a UI hint only, never as the basis for correctness.

## Phase 2 — filtering (not started)

- Expand the filter builder onto `MetadataSearchDto`: camera `make`/`model`, `city`/`country`, `personIds`, `albumIds`, `rating`.
- Populate dropdowns from Immich rather than hardcoding: `GET /api/search/suggestions`, `GET /api/albums`, `GET /api/search/person`.
- Saved filter presets in a new `filters` table, so "2019 phone photos" is one tap.
- Shuffle mode via `POST /api/search/random`.
- Progress bar backed by `POST /api/search/statistics`. Note the current readout is an estimate: `total` is per-filter but the decided count is global, so decisions made under other filters are subtracted too.

Worth doing the live contract check first — it may change assumptions this UI would be built on.

## Phase 3 — Docker (not started)

- Multi-stage `node:22-alpine`. `better-sqlite3` needs `python3`, `make`, `g++` in the build stage; the runtime stage carries production deps only and runs `node build`.
- Volume-mount `/data`; `REVIEW_DB_PATH` defaults there.
- Env: `IMMICH_URL`, `IMMICH_API_KEY`, `PORT`, `ORIGIN`.
- `docker-compose.yml` joining Immich's existing network, so `IMMICH_URL` can be the internal `http://immich-server:2283` rather than crossing the LAN.
- Healthcheck on `/healthz`, which already exists and pings `GET /api/users/me`.

## Bugs found and fixed

Recorded because each was found by a test rather than by reading the code, and each would have been painful in use.

| Bug | Symptom | Fix |
|---|---|---|
| Queue paging never terminated | `nextPage` returned the same page forever once a page yielded more than `want` items. The client looped, collecting duplicates. | `want` became a floor rather than a cap: every asset pulled from a page is returned, so `nextPage` is always the next unfetched page. `src/lib/server/queue.ts` |
| Cached tag ids went permanently stale | Deleting the `Review` tag in Immich (which removes both children) left the flusher retrying dead ids forever, backlog stuck, only a log line to show it. | `invalidateReviewTags()`; any 4xx on a tag write drops the cache so the retry recreates the tags. `src/lib/server/tags.ts`, `decisions.ts` |
| Individually-rejected rows were never retried | When Immich rejected specific assets, their rows were bumped but nothing rescheduled a flush, so they sat unsynced until the next swipe. | A successful flush that leaves retryable rows schedules another attempt. `src/lib/server/decisions.ts` |
| Build required a populated `.env` | `vite build` imports server modules to analyse them, so module-scope env validation and DB opening ran during the build and failed it. | Config and the database are resolved lazily; startup moved to SvelteKit's `init` hook. |

## Out of scope

Multi-user login, editing photos, uploading, and any bulk-delete UI. Deleting discarded assets stays a manual step in Immich.
