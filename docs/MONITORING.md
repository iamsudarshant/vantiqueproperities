# Monitoring

A lightweight monitoring layer with no paid services and no email alerts (SMTP is not configured). Two scheduled scripts and one admin page:

| Piece | What it does |
|---|---|
| `apps/web/scripts/monitor-health.ts` (`npm run monitor:health`) | Runs every check once and writes `data/monitor/health-<UTC stamp>.json`, `latest.json`, `latest.md`. It also inserts a row into `monitor_runs` (migration 019). Exit code: 0 ok, 1 warn, 2 fail, 3 crashed |
| `apps/web/scripts/monitor-retry-geo.ts` (`npm run monitor:retry-geo`) | When an Overpass mirror answers, runs the existing `geo:highways` and `geo:osm-locate` npm scripts with `--max-minutes`. Their code is not modified. It is lock-protected |
| `/admin/health` (admin only) | Shows the latest run with status icon and text per check, trends of the pins count and mean quality, and the last geo retry. Has a rate-limited **Run checks now** button |
| `apps/web/src/lib/monitor/` | `config.ts` (thresholds), `evaluate.ts` (pure threshold logic and secret masking, unit-tested), `checks.ts`, `persist.ts`, `read.ts` |

## Checks

Each check returns **ok**, **warn** or **fail**. The run's overall status is the worst of them. Every threshold lives in `MONITOR_CONFIG` in `src/lib/monitor/config.ts`. Limits are exclusive: "warn 0" means "warn when more than 0".

| Group | Check | Warn | Fail |
|---|---|---|---|
| Database | Connection (latency) | > 500 ms | unreachable, or > 5 s |
| Database | Migration level: files in `db/migrations` not in `schema_migrations` | > 0 pending | — |
| App | `/`, a published project page, `/developers`, a district area page, and `/api/health` (must report `ok`), `/api/projects`, `/api/projects/map`, `/api/search/suggest`, `/api/infra`, `/api/geo/boundaries` | latency > 4 s | non-2xx/3xx, no response, invalid JSON, > 20 s |
| External maps | OpenFreeMap style JSON, AWS terrain tile, EOX satellite tile (one request each) | > 5 s | error or > 14 s |
| Overpass | `maps.mail.ru` and `overpass.kumi.systems`: one tiny interpreter query each | mirror down | no mirror up ("Overpass available for geo jobs") |
| Overpass | Last geo retry run (from `data/monitor/retry-geo-state.json`) | a job exited with an error | — |
| Data freshness | Last published registry import | > 45 days | > 90 days or never |
| Data freshness | Last pipeline batch or enrichment job | > 14 days, or a batch running > 6 h | — |
| Data freshness | Location candidates pending | > 500 | — |
| Data freshness | Pins (projects with `location_status <> 'pending'`) compared with the previous run | any drop, or zero | drop > 5 % |
| Data freshness | Quality scores (`project_quality`): mean and 0–19 / 20–39 / 40–59 / 60–79 / 80–100 distribution | scored > 7 days ago, or coverage < 95 % | empty, > 30 days, or coverage < 50 % |
| Data freshness | Open conflicts: `conflict_log` unresolved or manual, plus `data_conflicts` open | > 50 | > 1000 |
| Data freshness | Failed `pipeline_jobs` + `enrichment_jobs` in the last 24 h | > 0 | > 50 |
| Backups | Newest `*.sql.gz` in `BACKUP_DIR` or `backups/` (written by `npm run db:backup`, `scripts/backup-db.mjs`) | > 26 h old or < 1 MB | > 72 h old, < 100 KB, or none |
| Disk | Free space on the volumes holding `data/` and `apps/web/public/uploads` | < 5 GB or < 10 % | < 1 GB or < 5 % |
| Logs | App error log (`MONITOR_APP_LOG`, else `~/.pm2/logs/mmr-property-map-error.log`): error lines in the last 256 KB, if written in 24 h | > 0 | > 50 |
| Logs | `audit_log` actions containing `fail`/`error` in 24 h | > 0 | > 20 |
| Logs | Failed imports in 7 days | > 0 | — |

The dev server logs only to its console, so with no PM2 log file the app-log check reports "no log file" (ok). In production, PM2 writes the error log the check reads.

**External politeness.** Each external target gets at most one request per run. The requests use a generic User-Agent (`MONITOR_UA` in `config.ts`) and a timeout. `overpass-api.de` is never contacted: it answers 406 to this client, and that block is respected (see `docs/RUNBOOK.md`).

**No secrets.** The DB URL is shown masked (`mysql://***@host:port/db`). Error messages pass through `sanitizeError()`, which strips the DB user, password and URL before they reach the report, the table or the page. Environment values are never read into a report.

## Running by hand

From `apps/web`:

```bash
npm run monitor:health                                  # against http://localhost:3000
npm run monitor:health -- --base-url=https://example.org
npm run monitor:retry-geo                               # runs only if a mirror is up
npm run monitor:retry-geo -- --force --only=geo:highways --max-minutes=9
```

Without the npm script lines, use `npx tsx --conditions=react-server --env-file=.env.local scripts/monitor-health.ts` (same arguments).

## Geo retry behaviour

1. **Lock.** `data/monitor/retry-geo.lock` is created atomically. A second run exits with code 4. A lock whose process is gone, or which is over 3 h old, is replaced.
2. **Probe.** One probe per mirror. If none answers, the run exits with code 5 and writes nothing else.
3. **Jobs.** Runs `npm run geo:highways -- --max-minutes=N`, then `npm run geo:osm-locate -- --max-minutes=N` (N = 25 by default). Both resume from their tile caches.
4. **Exit 0** (coverage complete): the job is marked complete in `data/monitor/retry-geo-state.json` and is skipped on later runs. Use `--force` for the quarterly highway refresh.
5. **Exit 2** (fetch incomplete): retried on the next hourly run.
6. **Other exit codes** are shown as a warning on `/admin/health`.
7. **Output.** Job output is appended to `data/monitor/retry-geo.log`.

The OSM candidates still go through the normal publish path: `npm run locations:auto-approve` or Admin → Location review (`docs/PINS.md`).

## Scheduling on Windows (Task Scheduler)

The owner registers the tasks once. Nothing registers itself.

1. Open PowerShell in `apps\web`. Use an elevated prompt only if you want `-WhenLoggedOff`.
2. Preview the tasks without changing anything:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1 -WhatIf
   ```
3. Register them:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1
   ```
   This creates two tasks in the Task Scheduler folder `\MMR\`. Both start 2 minutes after registration:
   - **MMR Monitor Health:** every 15 minutes, 10-minute time limit. Runs `monitor-health.ts --trigger=scheduled`; the last output goes to `data\monitor\task-health.log`.
   - **MMR Monitor Retry Geo:** every 60 minutes, 60-minute time limit. Runs `monitor-retry-geo.ts --max-minutes=25`; the last output goes to `data\monitor\task-retry-geo.log`.

   Both tasks use "If the task is already running: do not start a new instance".

   Options:
   - `-BaseUrl http://localhost:3000`: the app URL to probe. Use the production URL on the server.
   - `-HealthMinutes 15`, `-RetryGeoMinutes 60`, `-GeoMaxMinutes 25`.
   - `-WhenLoggedOff`: S4U logon, so the tasks run without a signed-in session. Needs an elevated prompt.
4. Check the tasks:
   ```powershell
   Get-ScheduledTask -TaskPath '\MMR\' | Get-ScheduledTaskInfo      # LastRunTime, LastTaskResult (0 ok, 1 warn, 2 fail)
   Start-ScheduledTask -TaskPath '\MMR\' -TaskName 'MMR Monitor Health'
   ```
5. Remove them:
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\register-monitor-task.ps1 -Unregister
   ```

The tasks need Node/npx on the user's PATH, MySQL (XAMPP) running, and `apps\web\.env.local`. The `LastTaskResult` code mirrors the health exit code, so a non-zero value in Task Scheduler means "look at `/admin/health`".

On Linux/VPS, use cron instead:

```cron
*/15 * * * * cd /srv/vpapp/apps/web && npm run monitor:health -- --trigger=scheduled > ../../data/monitor/task-health.log 2>&1
7 * * * *    cd /srv/vpapp/apps/web && npm run monitor:retry-geo > ../../data/monitor/task-retry-geo.log 2>&1
```

## Admin page

`/admin/health` is guarded by `requireRole("admin")`, like `/admin/users`; editors and agents get a 404. It shows:

- the latest run: overall status, check counts, and per-group tables with an icon **and** a text label per check;
- headline stats: pins, mean quality, candidates pending, Overpass mirror;
- line charts of the pins count and the mean quality over the last 96 runs, each with a "Show as table" view;
- the last geo retry.

**Run checks now** runs the same checks inside the app process, probing `MONITOR_BASE_URL` or `http://localhost:$PORT`; it never uses request headers. The button is limited to one run per 120 s across all users: an in-memory limit plus a database check against the newest `monitor_runs` row, so a scheduled run also counts. Each press is recorded in `audit_log` as `monitor.run`.

## Housekeeping

- `data/monitor/` keeps the newest 200 `health-*.json` files (about 2 days at 15-minute intervals).
- `monitor_runs` grows by about 100 rows a day; each row stores the full report, a few kB. Prune it yearly, for example: `DELETE FROM monitor_runs WHERE started_at < UTC_TIMESTAMP() - INTERVAL 180 DAY`.
- Add `data/monitor/` to `.gitignore`. The reports contain no secrets but are machine-specific.
