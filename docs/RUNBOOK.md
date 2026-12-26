# Operations Runbook

Commands run from `apps/web` unless noted. They read `apps/web/.env.local`.

## Routine

| When | Task | How |
|---|---|---|
| Daily | Database backup | `npm run db:backup`, scheduled with Windows Task Scheduler or cron. Copy the `backups/` folder off-server weekly |
| Monthly (or when AskRera publishes) | Registry refresh | Download the CSV from askrera.com/data/maharera-registered-projects/ into `data/raw/`. Then Admin → Imports → upload → review the dry run → Publish. Changes go to registry history; missing registrations are flagged, never deleted |
| Weekly | Location queue | Admin → Location review. Approve or reject OSM matches; place pins manually with evidence on the project editor |
| Weekly | Enquiries | Admin → Enquiries. Update status and add notes; assign to agents |
| After Overpass is reachable | OSM pilot | `npm run geo:osm-locate -- --max-minutes=9` (repeat until the summary says `coverage: complete`; each run resumes from the tile cache), then review in Admin → Location review. See *Overpass pipelines* below |
| After Overpass is reachable, then quarterly | Highway layer | `npm run geo:highways -- --max-minutes=9` (repeat until complete). Replaces the OSM features of the `highway` layer only when every tile was fetched |
| Quarterly | Infrastructure layers | `npm run geo:infra -- --refetch` (Wikidata) |
| As needed | Taluka boundaries | `npm run geo:boundaries` (fills missing ones; cached). Add `-- --overpass` to also search admin relations inside each district via Overpass |
| After adding migrations | Schema | `npm run db:migrate` (or `-- --to=NNN` to stop after a given migration, e.g. while another migration is still being written) |

## Overpass pipelines (`geo:osm-locate`, `geo:highways`, `geo:boundaries -- --overpass`)

The public Overpass API is unreliable for this client: overpass-api.de answers **406** (it refuses the client; respected, never worked around), and the `maps.mail.ru` / `overpass.kumi.systems` mirrors often answer 504 or hang. The scripts are built for this:

- Each tile is cached in `data/raw/osm/tiles/` (pilot) or `data/raw/osm/highways/`. A re-run only fetches the missing tiles. `--refetch` ignores the cache.
- A failing tile is retried across mirrors with exponential backoff (and long cool-downs for mirrors that hang), then split into 4 sub-tiles before it is reported as failed. One failed tile never aborts the run.
- A 200 response carrying an Overpass "runtime error" remark (timeout, partial data) counts as a failure and is never cached.
- After 3 tiles in a row fail completely, the run stops ("mirrors appear to be down"). Re-run later.
- `--max-minutes=N` stops fetching after N minutes and prints the summary, so a run fits a terminal/CI time limit.
- Results are written only when coverage is complete. A partial name index could make a name look "unique" and inflate the candidate score, and a partial highway fetch would replace a complete layer. `--allow-partial` overrides this deliberately.
- Each run prints a JSON summary: tiles ok / from cache / failed / not attempted, request status counts, named features, projects matched, and candidates by score band (high ≥ 0.85, medium 0.70–0.84, low < 0.70).
- Exit code 2 = fetch incomplete (nothing written).

## Restore a backup

```bash
# into a NEW database first, check it, then switch DATABASE_URL (or rename)
mysql -u root -e "CREATE DATABASE vpapp_mmr_restore CHARACTER SET utf8mb4"
gunzip -c backups/vpapp_mmr-YYYYMMDD-HHMMSS.sql.gz | mysql -u root vpapp_mmr_restore
```

(Verified 2026-11-16: the restore reproduced all 22,674 registrations and 260 infrastructure features.)

## Turning on integrations

| Feature | Set in `.env.local` / host environment | Check |
|---|---|---|
| Email (login codes + enquiries) | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` (for Gmail: an App Password) | `/api/health` shows `smtp: configured`; submit a test enquiry |
| AI assistant | `ANTHROPIC_API_KEY` (optional `AI_MODEL`, default `claude-opus-5-5`) | `/assistant`; optionally `npm run ai:eval` (paid) |
| S3/R2 media | `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PUBLIC_BASE_URL`, `S3_REGION` | Upload an image in the project editor |
| WhatsApp / call buttons | `NEXT_PUBLIC_WHATSAPP_NUMBER`, `NEXT_PUBLIC_CALL_NUMBER` (international format), then rebuild | Floating buttons on every public page (default +918898106409) |
| Errors | Admin → Errors (app_errors table); also JSON lines in the app logs | Server and browser errors, grouped; resolve to clear |

## Incidents

- **Site down:**
  1. Check `GET /api/health` (database / env).
  2. Check `pm2 logs mmr-property-map`.
  3. Check that MySQL is running.
- **Wrong data reported by a user:**
  1. Find the project in Admin → Projects.
  2. Correct it with a source note. The old value stays in provenance.
  3. If the registry itself is wrong, keep the registry value and add a data note.
- **Suspected leaked secret:**
  1. Rotate it at the provider.
  2. Update the environment and restart.
  3. If `AUTH_SECRET` changed, every user is signed out (expected).
- **Spam enquiries:**
  1. Mark them `spam`.
  2. Tighten the limits in `src/app/actions/engagement.ts` if needed.

## Never

- Never set `RATE_LIMIT_MULTIPLIER` or `MAIL_TRANSPORT=console` in production. These are test-only switches; console mail only works with `*_test` databases anyway.
- Never make media public without recorded rights.
- Never import portal-scraped data (see `docs/DATA_SOURCES_POLICY.md`).
