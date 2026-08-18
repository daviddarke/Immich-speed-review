# CLAUDE.md

Guidance for Claude Code working in this repo.

## Keep the docs in sync — every change

Three documents are part of the deliverable, not commentary on it. **Any change to behaviour, structure or status updates the relevant ones in the same turn as the code**, not in a later pass:

| File | Update it when |
|---|---|
| `README.md` | Setup, env vars, scripts, endpoints, keyboard shortcuts, architecture layout, or the status line change. |
| `PLAN.md` | A phase starts or finishes, a design decision is taken or reversed, a bug is found and fixed, or the outstanding list changes. Bump `Last updated`. |
| `CLAUDE.md` | An invariant below is added, removed or altered. |

Rules for doing it well:

- Do not describe work as done when it is not. `PLAN.md` distinguishes "complete", "not started" and "outstanding" deliberately — keep that honest, and keep the two Phase 1 caveats (never verified against a real Immich, never seen in a browser) until they are genuinely resolved.
- Do not let the docs describe files that do not exist, or scripts that are not in `package.json`. Check before writing.
- If a test count is quoted, re-run `npm test` and quote the real number.
- Record fixed bugs in `PLAN.md` only when the bug was non-obvious and the reasoning is worth keeping. Do not turn it into a changelog of every edit.

## Invariants — do not break these

1. **The app never deletes or trashes anything.** No `DELETE /api/assets`, no `POST /api/trash/*`. Discard applies a tag. The API key is expected to lack `asset.delete`, and a test asserts no destructive call is ever issued. If a feature seems to need deletion, stop and ask.
2. **The API key never reaches the browser.** All Immich calls live in `src/lib/server/`. Media is proxied through `src/routes/media/[id]/*`. Never emit an Immich URL, key, or query into client-side code or markup.
3. **Immich tags are the source of truth; SQLite is a disposable cache.** Any new state must be derivable from Immich, or it becomes load-bearing local state and breaks the design. If something genuinely cannot be derived, that is a decision to record in `PLAN.md`, not to make silently.
4. **No module-scope side effects in `src/lib/server/`.** `vite build` imports every server module to analyse it. Opening the database, reading required env, or calling Immich at import time fails the build. Config and the DB are lazily resolved (`getConfig()`, `getDb()`); startup runs from the `init` hook in `src/hooks.server.ts`.
5. **Swiping never waits on the network.** `/api/decide` writes to SQLite and returns; the background flusher syncs. Do not make the decide path await Immich.
6. **Forward `Range` on video.** `src/routes/media/[id]/video/+server.ts` must pass the request's `Range` upstream and return the 206, `Content-Range` and `Accept-Ranges` untouched. Dropping any of them breaks seeking, and Safari playback entirely.

## Working notes

- **Immich API version:** written against **v3.1.0**. The spec is large (~780KB) and not vendored; fetch it when you need to check a shape:
  `curl -sSL https://raw.githubusercontent.com/immich-app/immich/main/open-api/immich-openapi-specs.json`
  Prefer verifying against the spec over guessing. `src/lib/types.ts` holds hand-written narrow subsets — extend those rather than pulling in codegen.
- **`tagIds` is a positive filter only.** There is no "NOT tagged X" in Immich search. This is why the local index exists. Do not "simplify" it away.
- **`AssetResponseDto.tags`** is populated on search results in practice but is not in the spec's `required` list. Treat it as a UI hint; never rely on it for correctness.
- **`size` caps at 1000** on search endpoints.
- **`SearchAssetResponseDto.total` is the page size, not the match count.** The spec calls it "Total number of matching assets"; a real v3.1.0 returns `total === count === size` (verified: `size=1` -> `total=1` against a 55,226-asset library). **Never** read a total from `/search/metadata` — `POST /search/statistics` is the only endpoint that answers it, and `getFilterProgress()` in `queue.ts` is the way in. The mock reproduces the real behaviour, not the spec's description.
- **The Docker runtime stage copies `node_modules` from the build stage.** So anything added to `dependencies` must survive `npm prune --omit=dev`, and must not need a compiler at runtime — the runtime image has no toolchain. `adapter-node` leaves dependencies unbundled, which is why `node_modules` ships at all.
- **`AssetResponseDto.duration` has two shapes in the wild.** The current spec documents an integer of milliseconds (`null` for static images); older releases returned a `"H:MM:SS.mmm"` string. `parseDuration()` accepts either and returns `null` rather than throwing for anything else — one odd asset must not 500 a whole queue batch.

## Commands

```bash
npm run dev -- --host   # dev server, reachable on the LAN
npm run check           # typecheck (svelte-check); must be clean
npm test                # build, then 70 checks against the mock Immich
npm run mock-immich     # mock Immich alone, for poking at the UI by hand

docker compose up -d --build   # build from source and run; no registry involved
docker compose logs -f
```

Always run `npm run check` and `npm test` before reporting work as done. `npm test` needs no real Immich and touches no real library.

## Testing approach

`test/mock-immich.mjs` implements exactly the Immich endpoints this app uses, with shapes from the v3.1.0 spec, and exposes a `/__state` route for assertions. The suites drive the real built app as a child process.

Passing proves the app is internally consistent and matches the published spec. It does **not** prove a real Immich behaves the same way — say so rather than overclaiming. When adding a feature that touches Immich, extend the mock and add checks; the suites are the reason three real bugs were caught (see `PLAN.md`).

## Style

- Tabs, single quotes, semicolons — match the surrounding files.
- Svelte 5 runes (`$state`, `$derived`, `$props`, `$effect`), not the Svelte 4 store syntax.
- Comments explain *why*, especially where something looks odd but is deliberate (lazy config, `want` as a floor, the gesture overlay above the video). Do not narrate what the code plainly does.
