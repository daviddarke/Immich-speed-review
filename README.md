# Immich Review

A Tinder-style triage app for an [Immich](https://immich.app) library. One photo or video at a time: swipe right to keep, left to discard. Built for a phone on the local network, running on the same host as Immich.

## It never deletes anything

Discarding applies a `Review/Discard` **tag** in Immich. It does not delete, and it does not move the asset to the trash.

That is enforced structurally, not just by convention: the app never calls any destructive endpoint, so the API key it uses can be created **without** `asset.delete`. Withhold that permission and it is impossible for this app to lose a photo, however it misbehaves.

Actually removing the discarded assets is a separate, deliberate step you take in Immich's own UI once you trust the results. The app gives you an audit mode to review the discarded pile first.

## How review state is stored

| Where | What |
|---|---|
| **Immich tags** — `Review/Keep`, `Review/Discard` | The source of truth. Visible in Immich's own UI, portable, survives anything happening to this app. |
| **Local SQLite index** (`data/review.db`) | A disposable cache. Delete it any time; it rebuilds from the tags on next start. |

The local index exists for one specific reason. Immich's search API exposes `tagIds` as a *positive* filter only — there is no "assets NOT tagged X" predicate. So the un-reviewed queue cannot be expressed as a single Immich query: the app pages through your filter and subtracts the assets it already has decisions for. Doing that subtraction in SQLite is what keeps it fast on a large library.

Because the index is derived, "delete `data/review.db`" is a supported operation with a test dedicated to proving it works.

## Setup

### 1. Create an Immich API key

In Immich: **Account Settings → API Keys → New API Key**. Grant only:

- `asset.read` — search the library
- `asset.view` — fetch thumbnails and video
- `tag.create`, `tag.read`, `tag.asset` — create and apply the review tags

Do **not** grant `asset.delete`.

### 2. Configure

```bash
cp .env.example .env
```

| Variable | Required | Default | Notes |
|---|---|---|---|
| `IMMICH_URL` | yes | — | Immich origin, e.g. `http://localhost:2283`. No `/api` suffix (a trailing one is stripped for you). |
| `IMMICH_API_KEY` | yes | — | The key from step 1. |
| `REVIEW_DB_PATH` | no | `./data/review.db` | The disposable index. |
| `REVIEW_KEEP_TAG` | no | `Review/Keep` | `/` creates a nested tag in Immich. |
| `REVIEW_DISCARD_TAG` | no | `Review/Discard` | |
| `PORT` | no | `3000` | Production only. |
| `ORIGIN` | no | — | Not needed: `svelte.config.js` trusts all origins, because the app is LAN-only and gets reached by a mix of IPs and hostnames. |

### 3. Check the API contract against *your* server

The app was written against the Immich **v3.1.0** OpenAPI spec and its automated tests run against a mock built from that spec. That proves the app is internally consistent; it does not prove your instance behaves identically. Confirm before trusting it:

```bash
export IMMICH_URL=http://<host>:2283 IMMICH_API_KEY=<key>

# Auth works and the key is valid
curl -sS -H "x-api-key: $IMMICH_API_KEY" "$IMMICH_URL/api/users/me" | jq .email

# Tags can be created (this is idempotent and safe to re-run)
curl -sS -H "x-api-key: $IMMICH_API_KEY" -H 'Content-Type: application/json' \
  -X PUT "$IMMICH_URL/api/tags" -d '{"tags":["Review/Keep","Review/Discard"]}' | jq '.[].value'

# Search returns the fields the queue needs
curl -sS -H "x-api-key: $IMMICH_API_KEY" -H 'Content-Type: application/json' \
  -X POST "$IMMICH_URL/api/search/metadata" -d '{"size":1,"withExif":true}' \
  | jq '.assets | {total, count, item: .items[0] | {id, type, originalFileName, localDateTime, tags}}'
```

### 4. Run

```bash
npm install
npm run dev -- --host    # development, reachable on the LAN
```

or for production:

```bash
npm run build
npm start
```

Then open the app from your phone at `http://<host>:5173` (dev) or `http://<host>:3000`.

### 5. Or run it with Docker

The image is built from source on the host, so there is nothing to pull and no registry involved:

```bash
cp .env.example .env     # then fill in IMMICH_URL and IMMICH_API_KEY
docker compose up -d --build
```

`IMMICH_URL` has to be reachable **from inside the container**, so use the host's LAN address (`http://192.168.1.50:2283`), not `localhost`.

```bash
docker compose logs -f              # startup, resync progress, flusher activity
docker compose ps                   # health
docker compose up -d --build        # rebuild after a code change
```

The disposable index lands in `./data` on the host, so resetting it is still a file delete:

```bash
docker compose stop
rm data/review.db*
docker compose start                # logs will show "[decisions] resynced ..."
```

Notes:

- The container runs as uid 1000. On Linux, `./data` must be writable by that uid (`sudo chown 1000:1000 data`); Docker Desktop on macOS handles it for you.
- `unhealthy` means **Immich is unreachable**, not that this app has failed. It deliberately keeps accepting decisions while Immich is down and flushes them when it returns, so a red healthcheck is a pointer at Immich or the network.
- Decisions are written to SQLite before they are sent to Immich, so stopping the container never loses one — anything unsynced is swept on the next start.

## Using it

| Action | Gesture | Key |
|---|---|---|
| Discard | swipe left | `←` |
| Keep | swipe right | `→` |
| Skip (no decision, comes round again) | swipe up | `↑` |
| Undo | — | `U` or `Cmd/Ctrl+Z` |

Decisions are recorded optimistically: a swipe lands in the local index and returns immediately, then a debounced background flusher writes the tag to Immich in batches. Swiping never waits on the network, and if Immich is unreachable the decisions queue up and flush when it returns.

The start screen shows the sync backlog. If **Waiting to sync** is non-zero and not falling, Immich is unreachable — check the app log.

## Testing

```bash
npm test          # build, then run every suite against a mock Immich
npm run check     # typecheck
```

70 checks across two suites:

- **`test/api.test.mjs`** — queue paging and filtering, decisions becoming tags, exclusion of decided assets, undo, decision-flipping moving the tag rather than adding a second, audit mode, media proxying including `Range`/206 for video seeking, input validation, resync.
- **`test/resilience.test.mjs`** — deleting the index and having it rebuild from the tags; decisions surviving an Immich outage and flushing on recovery; and a standing assertion that no destructive call is ever issued.

`test/mock-immich.mjs` is a fake Immich implementing exactly the endpoints this app uses, with shapes from the v3.1.0 spec. Run it standalone with `npm run mock-immich` to poke at the UI with 250 fake assets and no real library at risk.

## Architecture

The API key never reaches the browser. Every Immich call happens in `src/lib/server/`, and images and video are streamed through this app's own `/media/*` routes.

```
src/
  lib/
    server/            server-only; the API key lives here and nowhere else
      config.ts        env parsing, resolved lazily
      immich.ts        typed fetch wrapper over the Immich REST API
      tags.ts          resolves Review/Keep and Review/Discard, caching their ids
      db.ts            the disposable SQLite index
      decisions.ts     record, undo, background flusher, resync
      queue.ts         builds the un-reviewed batch
      startup.ts       one-time connect / tag / index-rebuild
    components/        SwipeDeck, AssetCard
    types.ts           narrow subsets of the Immich DTOs
    filter.ts          ReviewFilter <-> URL search params
  routes/
    +page.svelte       filter and status screen
    review/            the swipe deck
    api/               queue, progress, decide, undo, stats, resync
    media/[id]/        preview and video proxies (forwards Range)
    healthz/           for the Docker healthcheck
test/                  mock Immich and the suites
Dockerfile             multi-stage build; runtime stage carries no toolchain
docker-compose.yml     build-from-source deployment, no registry needed
```

See [PLAN.md](./PLAN.md) for phase status and the decisions behind this design, and [CLAUDE.md](./CLAUDE.md) for the invariants to preserve when changing the code.

## Status

Phase 1 (the review loop) is complete and tested against the mock, and Phase 3 (Docker packaging) is built. Phase 2 (a fuller filtering system) is not started.

Two things remain unverified and are worth knowing before you trust it: the deck has been rendered in headless Chrome against the mock, but **video playback, seeking and touch gestures on a real phone have not been checked**; and the app has been exercised against a real Immich only enough to catch one shape mismatch, so run the contract checks above. See [PLAN.md](./PLAN.md).
