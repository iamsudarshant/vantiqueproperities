#!/bin/sh
# Container start: apply pending database migrations, then start Next.js.
#   RUN_MIGRATIONS=0   skip migrations (e.g. a second replica)
# Migrations run in a transaction each (scripts/migrate.ts); a failure stops the start, so a broken schema is
# never served. Background jobs (email outbox, daily backup) run as a Coolify scheduled task:
#   node node_modules/tsx/dist/cli.mjs --conditions=react-server scripts/jobs.ts
set -eu
cd /app/apps/web

if [ "${RUN_MIGRATIONS:-1}" = "1" ]; then
  echo "[entrypoint] applying database migrations"
  node node_modules/tsx/dist/cli.mjs scripts/migrate.ts
fi

echo "[entrypoint] starting Next.js on ${HOSTNAME:-0.0.0.0}:${PORT:-3000}"
exec node node_modules/next/dist/bin/next start -H "${HOSTNAME:-0.0.0.0}" -p "${PORT:-3000}"
