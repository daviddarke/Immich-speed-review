# Plan and status

Living document. Updated whenever the code changes — see the doc-sync rule in [CLAUDE.md](./CLAUDE.md).

Last updated: 2026-08-18 (progress counts)

## Goal

A fast, phone-friendly way to triage a large Immich library: one asset at a time, swipe right to keep, left to discard. Runs on the same host as Immich, reachable over the LAN, and uses the Immich API for essentially all state so nothing important lives only in this app.

## Phase status

| Phase | State |
|---|---|
| **1 — the review process** | Complete, 70 automated checks passing against a mock Immich |
| **2 — a good filtering system** | Not started |
| **3 — package as a Docker image** | Built: multi-stage `Dockerfile` and a build-from-source `docker-compose.yml`. Smoke-tested in a container against the mock; **not yet run in Docker against a real Immich** |

### Outstanding before Phase 1 is truly signed off

1. **Verify against a real Immich server.** Partly done, and it immediately found a real mismatch: `duration` came back as a number, not the string the mock served, and every queue request 500'd (see Bugs found and fixed). That is fixed, but the rest of the contract checks in README.md still need running against a real `IMMICH_URL` and API key — one confirmed divergence means others are plausible.
2. **Verify the deck in a browser.** Partly done. The review deck has now been rendered in headless Chrome against the mock, which found the collapsed-deck layout bug below and confirmed the media proxy paints a real image into the card. Still unverified: **video playback and seeking**, and **touch gestures on an actual phone** — a headless pointer is not a finger, and nothing about the swipe feel has been judged.

## Decisions taken

| Question | Decision | Why |
|---|---|---|
| What does discard do? | Applies a `Review/Discard` tag. Never trashes, never deletes. | Zero risk. Deleting stays a deliberate manual step in Immich's own UI. |
| Where does review state live? | Two Immich tags, `Review/Keep` and `Review/Discard`. | Source of truth, visible in Immich, survives this app entirely. |
| Local cache? | A SQLite index, treated as **disposable** — rebuildable from the tags at any time. | Immich search has no "NOT tagged X" predicate, so the un-reviewed queue needs local subtraction. Being derived means it is never load-bearing. |
| Stack | SvelteKit fullstack, `adapter-node`. | One process, one image, good touch story, same framework Immich itself uses. |
| Access | LAN-only, one API key in `.env`, no login. | Homelab behind a router. Anyone who reaches the port can review. |
| Media | Images and videos. | Videos stream through the proxy with `Range` forwarded. |

| How is it distributed? | Not at all. `docker-compose.yml` builds from source on the host with `build: .`. | A single-host LAN tool that already sits beside Immich gains nothing from a registry, and publishing images is real ongoing work — tags, versioning, a release workflow. `docker compose up -d --build` is the whole deployment. |
| Base image? | `node:22-bookworm-slim`. **Reverses** the `node:22-alpine` choice recorded here earlier. | `better-sqlite3` publishes prebuilt binaries for glibc but not musl, so alpine means compiling it from source: ~2–3 min of build time plus `python3`/`make`/`g++` in the build stage, to save roughly 100MB. Not a good trade for a tool rebuilt by hand on one machine. |
| Where does the container's index live? | Bind-mounted `./data`, with `REVIEW_DB_PATH` pinned to `/data/review.db` by Compose. | "Delete the index" is a documented, tested operation, and it should stay a plain `rm` on the host rather than a `docker volume rm`. |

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

`AssetResponseDto.duration` is documented as an integer of **milliseconds** (`null` for static images), but older Immich releases returned a `"H:MM:SS.mmm"` string and both are still deployed. The app accepts either — see the bug below.

**`SearchAssetResponseDto.total` cannot be used.** The spec documents it as "Total number of matching assets"; a real v3.1.0 returns the size of the page instead — `size=1` gives `total=1`, `size=100` gives `total=100`, against a library of 55,226. `POST /search/statistics` (`StatisticsSearchDto`) is the only source of a real total, it accepts `tagIds`, and Immich ignores fields that DTO does not declare rather than rejecting them. See the bug below.

Two behaviours relied on: `withDeleted` defaults false, so trashed assets never appear in the queue; and `AssetResponseDto.tags` is populated on search results in practice but is **not** in the spec's `required` list, so it is treated as a UI hint only, never as the basis for correctness.

## Phase 2 — filtering (not started)

- Expand the filter builder onto `MetadataSearchDto`: camera `make`/`model`, `city`/`country`, `personIds`, `albumIds`, `rating`.
- Populate dropdowns from Immich rather than hardcoding: `GET /api/search/suggestions`, `GET /api/albums`, `GET /api/search/person`.
- Saved filter presets in a new `filters` table, so "2019 phone photos" is one tap.
- Shuffle mode via `POST /api/search/random`.
- Progress bar backed by `POST /api/search/statistics`. Note the current readout is an estimate: `total` is per-filter but the decided count is global, so decisions made under other filters are subtracted too.

Worth doing the live contract check first — it may change assumptions this UI would be built on.

## Phase 3 — Docker (built)

`Dockerfile`, `.dockerignore` and `docker-compose.yml`. No application code changed: the app was already container-shaped, because config and the database resolve lazily and startup runs from the `init` hook (invariant 4), so `vite build` inside the image needs no env and contacts nothing.

- **Multi-stage, both stages `node:22-bookworm-slim`.** The build stage runs `npm ci`, `npm run build`, then `npm prune --omit=dev`; the runtime stage copies `build/`, the pruned `node_modules` and `package.json`. Copying `node_modules` rather than reinstalling means the `better-sqlite3` binary the runtime loads is the exact one produced during the build, and the runtime image needs neither network nor compiler.
- **`node_modules` is not optional.** `adapter-node` leaves `dependencies` unbundled — `build/` only *imports* `better-sqlite3` — so a `build/`-only image would fail at first query.
- **`.dockerignore` is partly a security control.** `COPY . .` would otherwise bake `.env`, and with it the Immich API key, into an image layer.
- **Runs as uid 1000**, with `/data` chowned in the image so a seeded volume is writable.
- **Healthcheck via `node -e`**, since `bookworm-slim` has no curl or wget. `/healthz` is 503 whenever Immich is unreachable, so `unhealthy` means "Immich is down" — the app keeps accepting decisions in that state by design (invariant 5), and the flusher drains the backlog on recovery.
- **The suite is not run during the image build.** It spawns the mock and the built app on fixed ports; keeping it a host-side gate avoids doubling build time and the confusing failures a port collision produces.

Not done: never run in Docker against a real Immich, and no ARM/x86 multi-arch story (it builds for whatever the host is, which is the point).

## Bugs found and fixed

Recorded because each was found by a test rather than by reading the code, and each would have been painful in use.

| Bug | Symptom | Fix |
|---|---|---|
| Queue paging never terminated | `nextPage` returned the same page forever once a page yielded more than `want` items. The client looped, collecting duplicates. | `want` became a floor rather than a cap: every asset pulled from a page is returned, so `nextPage` is always the next unfetched page. `src/lib/server/queue.ts` |
| Cached tag ids went permanently stale | Deleting the `Review` tag in Immich (which removes both children) left the flusher retrying dead ids forever, backlog stuck, only a log line to show it. | `invalidateReviewTags()`; any 4xx on a tag write drops the cache so the retry recreates the tags. `src/lib/server/tags.ts`, `decisions.ts` |
| Individually-rejected rows were never retried | When Immich rejected specific assets, their rows were bumped but nothing rescheduled a flush, so they sat unsynced until the next swipe. | A successful flush that leaves retryable rows schedules another attempt. `src/lib/server/decisions.ts` |
| The progress readout was counting the page, not the library | The header read "86 left of 100" on a 55,226-asset library, and the progress bar was meaningless. `getQueueBatch` returned Immich's `assets.total`, which a real server sets to the size of the page — so "total" was always `PAGE_SIZE`. Worse, `remaining` subtracted the all-filters decision count from it, so both numbers were artefacts. The mock returned a true match count, matching the spec's *description*, so 59 passing checks proved nothing. | `total` is gone from the queue response entirely, so it cannot be misread again. New `POST /api/progress` -> `getFilterProgress()` runs three `/search/statistics` calls (all, `tagIds:[keep]`, `tagIds:[discard]`) for exact, filter-scoped counts; the client takes that snapshot once and subtracts its own decisions. The mock now returns `total: items.length` like a real server, which is what makes the regression checks meaningful. `src/lib/server/queue.ts`, `src/routes/api/progress/+server.ts`, `test/mock-immich.mjs` |
| The deck collapsed to zero height | The review screen rendered its header, buttons and hints but no card, which looked exactly like images failing to load. `main` declared `grid-template-rows: auto auto auto 1fr auto` for five children, but the error banner is conditional — so with no error the deck landed on an `auto` row and `.hints` took the `1fr`. Since `.slot` is `position: absolute; inset: 0`, the card was in the DOM at zero height. | `main` is now a flex column with `flex: 1` on the deck area, so conditional children cannot steal the free space. Positional `grid-template-rows` and conditional children do not mix. `src/routes/review/+page.svelte` |
| The mock's JPEG did not decode | The mock served a 187-byte JPEG with valid headers but no scan data. It satisfied every API assertion (200, `image/jpeg`), yet a browser fired `error` rather than `load`, so the card never reached `loaded` and the image stayed at `opacity: 0` — indistinguishable from a broken proxy while diagnosing the bug above. | The mock now serves a real, decodable 64×48 JPEG. A media fixture has to survive an actual decoder, not just a content-type check. `test/mock-immich.mjs` |
| Asset duration was assumed to be a string | The first real Immich returned `duration` as an integer of milliseconds, so `duration.split(':')` threw and **every** `POST /api/queue` 500'd — the app was unusable against a real server despite a green suite. | `parseDuration()` now handles milliseconds-as-number and the legacy `"H:MM:SS.mmm"` string, and returns `null` for anything else instead of throwing. The mock now serves the millisecond shape, with one asset kept on the legacy string so both paths stay covered. `src/lib/server/queue.ts` |
| Build required a populated `.env` | `vite build` imports server modules to analyse them, so module-scope env validation and DB opening ran during the build and failed it. | Config and the database are resolved lazily; startup moved to SvelteKit's `init` hook. |

## Out of scope

Multi-user login, editing photos, uploading, and any bulk-delete UI. Deleting discarded assets stays a manual step in Immich.
