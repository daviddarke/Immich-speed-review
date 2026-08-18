# syntax=docker/dockerfile:1

# --------------------------------------------------------------------- build
# bookworm (glibc), not alpine: better-sqlite3 publishes prebuilt binaries for
# glibc but not musl, so alpine would mean compiling it from source and carrying
# python3/make/g++ in the build stage. See PLAN.md for the reversal.
FROM node:22-bookworm-slim AS build

WORKDIR /app

# Dependencies first, so a source-only change does not reinstall them.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# `vite build` imports every server module to analyse it. That is safe here only
# because config and the database are lazily resolved and startup runs from the
# `init` hook -- see invariant 4 in CLAUDE.md. It needs no env and touches no
# Immich instance.
#
# Pruning in this stage rather than reinstalling in the next one means the
# compiled better-sqlite3 binary the runtime uses is the exact one produced here.
RUN npm run build && npm prune --omit=dev

# ------------------------------------------------------------------- runtime
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    PORT=3000 \
    REVIEW_DB_PATH=/data/review.db

WORKDIR /app

# adapter-node leaves `dependencies` unbundled, so better-sqlite3 has to be a
# real node_modules entry -- the build output only imports it.
COPY --from=build /app/build ./build
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/package.json ./package.json

# The disposable index lives on a mount. Owned by uid 1000 so the non-root user
# can write it when Docker seeds the volume from the image.
RUN mkdir -p /data && chown -R node:node /data

USER node

EXPOSE 3000

# `node -e` rather than curl: bookworm-slim ships neither curl nor wget, and
# neither is worth adding to the runtime image just for this.
#
# /healthz is 503 whenever Immich is unreachable, so "unhealthy" means "Immich is
# down", not "this app is broken" -- it deliberately keeps taking decisions in
# that state (invariant 5).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "build"]
