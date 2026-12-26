# syntax=docker/dockerfile:1.7
#
# Production image for the Vantique web app (Next.js + PostgreSQL).
# Build context is the REPOSITORY ROOT (the app needs ../../db/migrations):
#   docker build -f apps/web/Dockerfile -t vantique-web .
# Coolify: base directory "/", Dockerfile location "/apps/web/Dockerfile", port 3000.
#
# Runtime layout (mount persistent volumes on these):
#   /app/apps/web/public/uploads   uploaded media (local storage mode; unused when S3_* is set)
#   /app/apps/web/var              field-media staging, upload sessions
#   /app/backups                   daily database backups written by scripts/jobs.ts

ARG NODE_IMAGE=node:22-bookworm-slim

# ---- dependencies ---------------------------------------------------------------
FROM ${NODE_IMAGE} AS deps
WORKDIR /app/apps/web
COPY apps/web/package.json apps/web/package-lock.json ./
# --ignore-scripts: no install-time code from dependencies runs during the build (supply-chain hardening).
RUN npm ci --ignore-scripts --no-audit --no-fund

# ---- build ----------------------------------------------------------------------
FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY --from=deps /app/apps/web/node_modules ./apps/web/node_modules
COPY apps/web ./apps/web
COPY db ./db
WORKDIR /app/apps/web
# NEXT_PUBLIC_* values are inlined into the browser bundle at build time (set them as build variables).
ARG NEXT_PUBLIC_SITE_URL=https://vantiqueproperties.com
ARG NEXT_PUBLIC_MAP_STYLE_URL=https://tiles.openfreemap.org/styles/positron
ARG NEXT_PUBLIC_WHATSAPP_NUMBER=
ARG NEXT_PUBLIC_SATELLITE_TILES=
ARG NEXT_PUBLIC_SATELLITE_MAXZOOM=
ARG NEXT_PUBLIC_SATELLITE_ATTRIBUTION=
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL \
    NEXT_PUBLIC_MAP_STYLE_URL=$NEXT_PUBLIC_MAP_STYLE_URL \
    NEXT_PUBLIC_WHATSAPP_NUMBER=$NEXT_PUBLIC_WHATSAPP_NUMBER \
    NEXT_PUBLIC_SATELLITE_TILES=$NEXT_PUBLIC_SATELLITE_TILES \
    NEXT_PUBLIC_SATELLITE_MAXZOOM=$NEXT_PUBLIC_SATELLITE_MAXZOOM \
    NEXT_PUBLIC_SATELLITE_ATTRIBUTION=$NEXT_PUBLIC_SATELLITE_ATTRIBUTION \
    NEXT_TELEMETRY_DISABLED=1 \
    NODE_ENV=production
RUN npm run build \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund \
 && rm -rf .next/cache

# ---- runtime --------------------------------------------------------------------
FROM ${NODE_IMAGE} AS runner
# tini: proper PID 1 (signals, zombie reaping); ffmpeg: staff video uploads; curl: container health check.
RUN apt-get update \
 && apt-get install -y --no-install-recommends tini ffmpeg curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    FFMPEG_PATH=/usr/bin/ffmpeg \
    FFPROBE_PATH=/usr/bin/ffprobe
WORKDIR /app/apps/web
COPY --from=build --chown=node:node /app/db /app/db
COPY --from=build --chown=node:node /app/apps/web/package.json /app/apps/web/next.config.ts /app/apps/web/tsconfig.json ./
COPY --from=build --chown=node:node /app/apps/web/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/web/.next ./.next
COPY --from=build --chown=node:node /app/apps/web/public ./public
# scripts/ + src/ are needed at run time by migrations, background jobs and admin scripts (run with tsx).
COPY --from=build --chown=node:node /app/apps/web/scripts ./scripts
COPY --from=build --chown=node:node /app/apps/web/src ./src
COPY --chown=node:node apps/web/docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# Writable runtime folders, owned by the unprivileged user (named volumes inherit this ownership).
RUN mkdir -p public/uploads var /app/backups /app/data \
 && chown -R node:node public/uploads var /app/backups /app/data \
 && chmod 0755 /usr/local/bin/docker-entrypoint.sh
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD curl -fsS http://127.0.0.1:3000/api/health || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/docker-entrypoint.sh"]
