#!/bin/sh
# Production start (Coolify / Nixpacks, or any Linux host): apply pending database migrations, then start Next.js.
#   RUN_MIGRATIONS=0   skip migrations (e.g. a second replica)
#   NEXT_SERVER=builtin  plain `next start` instead of server.mjs (Brotli compression)
#   BIND_HOST          listen address (default 0.0.0.0). HOSTNAME is NOT used: containers set it to their own id.
# Migrations run in a transaction each (scripts/migrate.ts); a failure stops the start, so a broken schema is
# never served. Background jobs (email outbox, daily backup) run as a Coolify scheduled task:
#   cd /app/apps/web && node node_modules/tsx/dist/cli.mjs --conditions=react-server scripts/jobs.ts
set -eu
cd "$(dirname "$0")"

if [ "${RUN_MIGRATIONS:-1}" = "1" ]; then
  echo "[start] applying database migrations"
  node node_modules/tsx/dist/cli.mjs scripts/migrate.ts
fi

if [ "${NEXT_SERVER:-custom}" = "builtin" ]; then
  echo "[start] starting Next.js (next start) on ${BIND_HOST:-0.0.0.0}:${PORT:-3000}"
  exec node node_modules/next/dist/bin/next start -H "${BIND_HOST:-0.0.0.0}" -p "${PORT:-3000}"
fi
# server.mjs: Next.js with Brotli/gzip compression (see the file header).
echo "[start] starting Next.js (server.mjs) on ${BIND_HOST:-0.0.0.0}:${PORT:-3000}"
exec node server.mjs
