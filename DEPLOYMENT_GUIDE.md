# Deployment Guide

## Local development (Windows, no Docker)

The app runs on **PostgreSQL** since 2026-12-26 (it was MySQL before; see [docs/POSTGRES.md](docs/POSTGRES.md)).
Prerequisites: Node.js 22+, Git. No PostgreSQL install is needed: `npm run db:local` runs a private PostgreSQL 17 from npm (data in `apps/web/var/pgdata`, port 5433). Start it in its own terminal before `db:migrate` / `dev`.

```bash
cd apps/web
npm install                      # also copies the MapLibre worker into public/vendor/
cp .env.example .env.local       # then edit; at minimum DATABASE_URL and AUTH_SECRET
npm run db:migrate               # applies db/migrations (needs npm run db:local running)
npm run dev                      # http://localhost:3000
```

- `DATABASE_URL` for the local server: `postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp`.
- One-time copy of the old MySQL data into a freshly migrated database: `npm run db:copy-from-mysql -- mysql://root@127.0.0.1:3306/vpapp_mmr postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp`.
- Generate `AUTH_SECRET` with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
- Without SMTP settings, sign-in codes are printed in the `npm run dev` terminal. This happens in development only. In production, sign-in reports that email is not configured.
- Health check: `GET /api/health` returns only `{"status":"ok"}` to anonymous callers. Signed in as an admin, or with `Authorization: Bearer <HEALTH_TOKEN>`, it also shows database status, migration count and which integrations are configured (never their values).

### Importing the registry data

```bash
# download the CC BY 4.0 file from https://askrera.com/data/maharera-registered-projects/ into data/raw/
npm run import:maharera -- ../../data/raw/maharera-registered-projects.csv            # dry run (stages + diff report)
npm run import:maharera -- --publish-id <id>                                           # publish a staged import
npm run import:maharera -- ../../data/raw/maharera-registered-projects.csv --publish   # both in one go
```

You can also use **Admin → Imports** in the browser (admin role): upload, review the dry run, then publish.
- Re-importing a newer snapshot records every change in `registration_status_history`.
- Re-importing the same file is detected and changes nothing.

### Builders section (`/builders`)

Builders are brands with their own website. Their projects are the MahaRERA registrations each website lists, including those registered by a partner or project company (a different promoter). A project listed by two or more builders is shown as a joint development. The data is in [data/builders/builders.json](data/builders/builders.json), built from the owner-reviewed workbook [data/builder-projects-review.xlsx](data/builder-projects-review.xlsx).

```bash
npm run db:migrate                         # 031_builders.sql: builders, builder_projects
npm run builders:import                    # dry run
npm run builders:import -- --apply         # write (idempotent; matched by website host)
```

To hide a builder: `UPDATE builders SET is_published = 0 WHERE slug = '…'`.

### Tests

```bash
npm run lint && npm run typecheck && npm test   # unit tests (Vitest)
TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/vpapp_test npm test   # + DB integration tests
npx playwright install chromium                 # first time only
npm run e2e                                     # E2E: resets the _test DB, builds, runs `next start` on :3100 (desktop + mobile)
```

- `npm run e2e` needs port 3100 free (`reuseExistingServer` is off). The suite is order-dependent (phase1 imports the fixture CSV later specs use), so always run it in full from a freshly reset DB, as the web-server command does.
- CRM and security DB tests are opt-in: `TEST_DATABASE_URL=postgres://vpapp:vpapp_local@127.0.0.1:5433/<name>_test npx vitest run src/lib/crm/leads.integration.test.ts src/lib/security.integration.test.ts`.

Both the integration tests and E2E **empty and re-migrate a database whose name must end in `_test`** (they drop its `public` schema). They never touch `vpapp`. Integration tests use `TEST_DATABASE_URL` (e.g. `vpapp_test`); E2E defaults to a separate `vpapp_e2e_test` (override with `E2E_DATABASE_URL`).

## Configuration

**Never commit any of these values.** The template is [apps/web/.env.example](apps/web/.env.example).

| Variable | Required | Used for |
|---|---|---|
| `DATABASE_URL` | yes | MySQL/MariaDB connection |
| `AUTH_SECRET` | yes | Hashing of codes, session tokens and IPs (32+ chars) |
| `NEXT_PUBLIC_SITE_URL` | yes | Canonical URLs |
| `ADMIN_EMAILS` | no | Emails that receive the admin role on sign-in |
| `NEXT_PUBLIC_MAP_STYLE_URL` | no | Defaults to OpenFreeMap positron (free, no key) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` | for production | Sign-in codes and enquiry emails. For Gmail, use `smtp.gmail.com`, port 465 and an **App Password** (requires 2-Step Verification) |
| `ENQUIRY_NOTIFY_TO` | no | Defaults to vantiqueproperties@gmail.com |
| `ANTHROPIC_API_KEY`, `AI_MODEL` | Phase 10 | AI assistant (`claude-opus-5-5`) |
| `NEXT_PUBLIC_WHATSAPP_NUMBER` | optional | Floating WhatsApp button (default +918898106409) |
| `NEXT_PUBLIC_CALL_NUMBER` | optional | Floating call button (default: the WhatsApp number) |
| `NEXT_COMPRESS` | optional | `1` makes Next.js gzip responses itself. Leave unset: `server.mjs` already compresses (Brotli, else gzip) |
| `NEXT_SERVER` | optional | `builtin` runs plain `next start` instead of `server.mjs` (no app-level compression; Traefik then gzips). Unset by default |
| `TRUSTED_PROXY` | yes in production | Comma-separated IPs/CIDRs and/or presets: `loopback` (Apache/XAMPP or nginx on the same host), `private`, `cloudflare` (trusts CF-Connecting-IP only via a Cloudflare hop), `vercel` (automatic on Vercel). Production logs a warning when unset. See docs/SECURITY.md "Round 2" for per-deployment values; usually `loopback` or `loopback,cloudflare` |
| `MEDIA_SOURCES_CONTACT_URL` | no | Public website URL put in the image importer's User-Agent; required for Wikimedia Commons downloads (never a personal email). See docs/IMAGE_SOURCES.md |
| `HEALTH_TOKEN` | no | 24+ chars. `Authorization: Bearer <token>` unlocks the detailed `/api/health` checks; anonymous callers get only `{status}` |
| `OFFLINE_APP_ORIGINS` | no | Extra comma-separated origins allowed to call `/api/offline/*` (CORS). The Capacitor origins (`https://localhost`, `capacitor://localhost`, `http://localhost`) are always allowed. Add `http://localhost:5173` only to test the offline app in a browser |

## Upgrading to the 2026-12-16 release (prices, possession, staff-only login, offline sync, notes)

1. Back up: `npm run db:backup`.
2. `npm run db:migrate` applies 041 (asking/sellable prices, possession dates, offline device tokens, change feed) and 042 (staff project notes).
   - Migration 041 creates **triggers**. The database user needs the `TRIGGER` privilege (and, with binary logging on, `log_bin_trust_function_creators=1` or SUPER). XAMPP's root user has both.
3. Sign-in is now staff-only. Buyers no longer sign in. They use **Request consultation** (`/consultation`), and their saved projects stay on their own device (`/saved`).
4. Editing a project from the website asks for the staff member's MPIN. Signing in counts as a confirmation for 30 minutes. Staff without an MPIN set one under Account → Security.
5. Offline app: staff enter the server address (for example `https://vantiqueproperties.com`) in the app's Settings, then sign in with their MPIN. The full contract is in [docs/OFFLINE_SYNC_API.md](docs/OFFLINE_SYNC_API.md). Admins can sign out a lost device under Admin → Users → Offline app devices.

## Upgrading an existing install to the 2026-11-23/24 release (CRM, public access, security, image sources)

The 2026-11-23 release added migrations 032–035; round 2 (2026-11-24) added 036 (auto-block incidents) and 037 (image sources). All are additive and re-runnable; none deletes data. On the owner's PC, `vpapp_mmr` already has all of them (036 and 037 applied on 2026-11-24 after backup `backups/vpapp_mmr-20261124-074805.sql.gz`).

| Migration | Adds | Rollback |
|---|---|---|
| `032_crm.sql` | Buyers, leads (columns on `enquiries`), stage history, contacts, follow-ups, site visits, negotiations, closing, notifications; backfills existing enquiries | `db/rollback/032_crm_down.sql` |
| `033_security.sql` | `security_events`, `ip_blocks`, `security_settings` (auto-block off) | `db/rollback/033_security_down.sql` |
| `034_public_access.sql` | `public_access_rules` (empty = default project-page lock) | `db/rollback/034_public_access_down.sql` |
| `035_crm_email_link.sql` | Data only: links email-only enquiries to existing buyers | none (see its header) |
| `036_security_blocks.sql` | `security_block_incidents`; settings `auto_block_minutes=30`, `auto_block_loopback=0`; turns auto-block **on** unless an admin already changed it | `db/rollback/036_security_blocks_down.sql` |
| `037_media_sources.sql` | `media_source_candidates`, `media_source_runs`, 7 `source_registry` rows (image importer) | `db/rollback/037_media_sources_down.sql` (keeps stored media) |

```bash
cd apps/web
npm run db:backup          # always first; check the .sql.gz landed in backups/ (or BACKUP_DIR)
npm run db:migrate         # applies 032 … 037 in order
npm run db:migrate         # second run must print "No pending migrations"
npm run db:migrate -- --status
```

Then rebuild and restart the app (`npm run build`, `pm2 restart …`). Check:
- `SHOW COLUMNS FROM enquiries LIKE 'stage';` returns a row, and `SELECT COUNT(*) FROM enquiries` equals `SELECT COUNT(DISTINCT enquiry_id) FROM lead_stage_history`.
- `SELECT k, v FROM security_settings WHERE k LIKE 'auto_block%';` shows `auto_block_enabled 1`, `auto_block_minutes 30`, `auto_block_loopback 0` (unless an admin had chosen otherwise before 036).
- `SHOW TABLES LIKE 'media_source%';` returns `media_source_candidates` and `media_source_runs`.
- Anonymous `curl -s https://<site>/api/health` returns `{"status":"ok"}`.
- Admin → Security and Admin → Public access open for an admin and return 404 for an editor.

The app tolerates the tables being missing (the admin layout, dashboard, proxy and access policy fail open to safe defaults), so a deploy that runs before the migrations should not take the public site down. The admin dashboard shows a notice instead of CRM cards until 032 is applied; the other CRM pages need the 032 tables, so apply the migrations before staff use them.

**Backup rotation caution.** `scripts/backup-db.mjs` keeps the newest 14 `.sql.gz` files and deletes older ones. Given the never-delete rule, set `BACKUP_KEEP` higher (e.g. 100) or move old backups elsewhere before they rotate out.

### Rollback

Roll back in reverse order, only after a fresh backup, and rehearse on a scratch copy first (e.g. restore the backup into `vpapp_mmr_rbtest` and run the file there). The rollback files live in `db/rollback/`, so the migration runner never applies them.

```bash
npm run db:backup
mysql -u root vpapp_mmr < ../../db/rollback/037_media_sources_down.sql   # candidate/run history and 7 source_registry rows lost; stored media_assets kept
mysql -u root vpapp_mmr < ../../db/rollback/036_security_blocks_down.sql # incident history lost; untouched auto-block settings go back to off
mysql -u root vpapp_mmr < ../../db/rollback/034_public_access_down.sql   # access rules lost; page falls back to the default lock
mysql -u root vpapp_mmr < ../../db/rollback/033_security_down.sql        # security log, blocks and thresholds lost; gate fails open
mysql -u root vpapp_mmr < ../../db/rollback/032_crm_down.sql             # DROPS all CRM data (buyers, history, follow-ups, …)
```

- `enquiries.status` was kept in sync with the stage, so the pre-032 status workflow still has correct data after a rollback. `audit_log` rows (`crm.*`, `security.*`, `access.*`) are kept.
- 035 has no rollback file: to undo it, set `buyer_id` back to NULL for the enquiries it linked, using the backup taken before it ran. Rolling back 032 removes the column anyway.
- Code and schema must match: after rolling back 032, deploy the previous app build too (the current CRM pages need the 032 tables).

### Auto-blocking (owner decision 2026-11-24: on)

After migration 036, auto-blocking is **on** (`security_settings.auto_block_enabled = 1`, `auto_block_minutes = 30`), unless an admin had already changed the setting. It applies to **signed-out visitors only**: a validated session (any role, including buyers) is exempt from the page rate limits, risk scoring and automatic blocks. Manual blocks still apply to everyone.
1. A visitor who crosses the risk threshold is blocked for 30 minutes. Access returns by itself when the block expires; repeating the behaviour blocks them again for another 30 minutes (repeat #2, #3, …). An auto-blocked address can still open `/login`, so a real customer on a shared network can sign in.
2. Admin → Security → **Blocked visitors** groups the blocks per offender (also by /24 network and by user agent) with every stored detail, and offers Unblock now, Block permanently and Mark as allowed (each needs a reason; nothing is deleted).
3. Add allow entries for any address that must never be blocked (allow always wins over block). Loopback, allowlisted addresses and verified Googlebot/Bingbot are never auto-blocked.
4. To switch it off, or to change the block length (`auto_block_minutes`, 1–1440), use Admin → Security → thresholds. Expired and revoked blocks stay in `ip_blocks` and `security_block_incidents` as history.

Safeguards (from the 2026-11-24 review fixes):
- **In production, auto-blocking stays off until `TRUSTED_PROXY` is set.** On a direct origin the client picks its own X-Forwarded-For value and could get any address blocked, so the app only logs "would block" there. The startup log says so and Admin → Security shows "Auto-blocking: disabled until TRUSTED_PROXY is set". (The E2E server is exempt from this rule.)
- IPv6 visitors are counted and blocked per /64.
- An address with 6 or more User-Agent families (for example a mobile carrier's shared address) is recorded as "Shared address" and rate-limited, not blocked.
- At most 8 automatic blocks per /24 network (then one block for the network) and at most 30 new automatic blocks per minute per process.
- An address verified as Googlebot/Bingbot in the last 24 h is never auto-blocked.

**Public list limits (no settings to change).** Public visitors (signed out or role `user`) see at most 50 pages of any list and have a daily card budget: 3,000 cards per address for anonymous visitors, 6,000 per customer account. These numbers are code constants (`src/lib/access.ts`, `src/lib/security/card-budget.ts`) and await the owner's confirmation. Staff are never capped.

### Setting `TRUSTED_PROXY` for your hosting

The app must listen on loopback only (`next start -H 127.0.0.1 -p 3000`, or the same in `ecosystem.config.cjs`) with the app port firewalled. Then:

| Hosting | Proxy configuration | `TRUSTED_PROXY` |
|---|---|---|
| Apache / XAMPP reverse proxy on the same server (mod_proxy, mod_proxy_http, mod_headers) | `ProxyPreserveHost On`, `ProxyPass / http://127.0.0.1:3000/`, `ProxyPassReverse / http://127.0.0.1:3000/`, `RequestHeader set X-Forwarded-Proto "https"`, `RequestHeader unset X-Real-IP` (mod_proxy appends the client to X-Forwarded-For) | `loopback` |
| nginx on the same server | `proxy_set_header X-Forwarded-For $remote_addr;` (or `$proxy_add_x_forwarded_for`), `proxy_set_header X-Real-IP $remote_addr;`, `proxy_set_header X-Forwarded-Proto $scheme;` | `loopback` |
| Cloudflare → Apache/nginx → app | As above with the append form and **no** `mod_remoteip` / `real_ip` rewrite; firewall 80/443 to Cloudflare's ranges | `loopback,cloudflare` |
| Cloudflare → nginx with `real_ip_header CF-Connecting-IP` and `set_real_ip_from <Cloudflare ranges>` | nginx restores the client into `$remote_addr`; send `X-Forwarded-For $remote_addr` | `loopback` |
| Load balancer or container network on private addresses | The balancer appends to X-Forwarded-For | `private` (or its exact CIDR) |
| Vercel | Nothing to configure (automatic when `VERCEL=1`); counters are per serverless instance there | `vercel` or unset |

With PM2, put `TRUSTED_PROXY` in the `env` block of `ecosystem.config.cjs`. After deploying, check Admin → Security → Service health: "Your address (as the app sees it)" must be your real public IP, not `127.0.0.1` or the proxy's address, and the startup log must show no `[security] TRUSTED_PROXY` warning. Details: [docs/SECURITY.md](docs/SECURITY.md) "Round 2".

### Project-image importer (migration 037)

Researched sources, licences and the pilot results are in [docs/IMAGE_SOURCES.md](docs/IMAGE_SOURCES.md). There is no npm script yet (package.json was not changed this round); the proposed one is `"images:import": "tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts"`. Run from `apps/web`:

```bash
# Dry run (default): fetches pages and checks robots.txt, downloads no image, writes nothing
npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts --limit 20 --json ../../data/raw/media-sources/dry-run.json

# Write (only after a backup and the owner's go-ahead)
npm run db:backup
npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts --apply --project 3467,9152,2702
npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts --apply --source developer_site --limit 64
```

- Options: `--apply`, `--limit N` (projects, default 20, max 5000), `--project id,id,…`, `--source` (comma list of `developer_site`, `developer_youtube`, `brochure_pdf`, `wikimedia_commons`, `openverse`, `mapillary`; default all), `--max-per-project N` (default 8, max 30), `--json <file>` (save the report).
- Then review in **Admin → Media sources** (`/admin/media-sources`, editor+). Developer-site images on the approved site's own host go public at once with the owner's 2026-11-17 attestation; everything else waits for review.
- `MEDIA_SOURCES_CONTACT_URL` (the owner's public website, never a personal email) is required for Wikimedia Commons downloads; without it they are skipped and retried later. `MAPILLARY_TOKEN` has no effect today (Mapillary's robots.txt disallows its API; Openverse likewise).
- Each `--apply` run is listed under "Recent runs" and written to `audit_log`. `--apply` has **not** been run on `vpapp_mmr` yet.

### Security-event cleanup (owner decision 11)

```bash
npm run security:cleanup                 # dry run: prints how many rows are older than the retention
npm run security:cleanup -- --apply      # deletes them in batches of 5,000 and writes one audit_log row
npm run security:cleanup -- --days=120   # override the retention (minimum 30, maximum 3650)
```

The retention defaults to `security_settings.events_retention_days` (90). The script never touches `sessions`, `auth_otps`, `ip_blocks`, `security_block_incidents` or `audit_log`: purging expired sessions and sign-in codes has not been approved by the owner. It prints the size of `ip_blocks` and `security_block_incidents` so the owner can decide on archiving.

### Performance probe

```bash
NEXT_DIST_DIR=.next-perf npx next build
NEXT_DIST_DIR=.next-perf npx next start -p 3200      # never measure the :3000 dev server
npm run perf:vitals -- http://localhost:3200 ../../docs/perf/after.json --runs=3
```

Results and the before/after comparison are in [docs/PRODUCTION_READY_REPORT.md](docs/PRODUCTION_READY_REPORT.md). A `next build` may add its dist dir's `types` paths to `tsconfig.json` and rewrite `next-env.d.ts`; restore them after a perf build.

## Production

### Production on Coolify (PostgreSQL) — vantiqueproperties.com

Full go-live checklist: [docs/PRODUCTION_CHECKLIST.md](docs/PRODUCTION_CHECKLIST.md). Database layer: [docs/POSTGRES.md](docs/POSTGRES.md).

1. **Application** (Coolify → project *Vantique* → production): source = the private GitHub repository through
   the Coolify GitHub App, branch `main`, build pack **Nixpacks** (no Dockerfile; see `nixpacks.toml` and the root
   `package.json`), base directory `/`, port **3000**, health check `/api/health`, domains
   `https://vantiqueproperties.com,https://www.vantiqueproperties.com` (one redirects to the other).
2. **Environment variables** (Coolify → Environment Variables; never in files):
   - Build variables: `NEXT_PUBLIC_SITE_URL=https://vantiqueproperties.com`, `NEXT_PUBLIC_MAP_STYLE_URL` (and the
     other `NEXT_PUBLIC_*` you use). They are compiled into the browser bundle; redeploy after changing them.
   - Runtime: `DATABASE_URL` (internal Postgres URL, `postgres://USER:PASS@<internal-host>:5432/<db>`), `AUTH_SECRET`,
     `ADMIN_EMAILS`, `TRUSTED_PROXY=private`, `HEALTH_TOKEN`, SMTP values, optional `ANTHROPIC_API_KEY` / `S3_*`.
     `DATABASE_SSL=require` only if the database is reached over a public network.
3. **Persistent storage:** volumes on `/app/apps/web/public/uploads` (media), `/app/apps/web/var` (staging),
   `/app/backups` (daily logical backups).
4. **Scheduled task** (every 5 minutes, container of the app):
   `cd /app/apps/web && node node_modules/tsx/dist/cli.mjs --conditions=react-server scripts/jobs.ts`
   (outbox, reminders, daily backup).
5. **Deploy.** `apps/web/start.sh` applies pending migrations (`scripts/migrate.ts`, one transaction each) and then
   starts `server.mjs`: the Next.js server wrapped in Brotli/gzip compression (Brotli quality 4, files over 1 KB).
   Traefik picks gzip whenever a browser offers gzip and br at equal weight, so the app compresses itself and Traefik
   passes the already-encoded response through. `NEXT_SERVER=builtin` falls back to `next start`. A failed migration
   stops the start, so a half-migrated schema is never served.
6. **First data load** (once): from a PC with the MySQL copy, run
   `npm run db:copy-from-mysql -- mysql://root@127.0.0.1:3306/vpapp_mmr --out vpapp-data.sql`, then apply the file to
   the production database after the first deploy has created the schema, and copy `apps/web/public/uploads` into
   the uploads volume. Or restore an app backup with `npm run db:restore`.
7. **Continuous deployment.** Every push to `main` runs CI (`.github/workflows/ci.yml`). When lint, typecheck,
   tests, the secret scan and the production build pass, the `deploy` job asks Coolify to deploy the new commit
   (`.github/scripts/coolify-deploy.mjs`) and waits for it; a failed deploy fails the job and the old version stays
   live. It needs the repository secret `COOLIFY_TOKEN` (a Coolify API token with *deploy* and *read:sensitive*).
   Coolify's own auto-deploy on push is turned off so each commit deploys once.
7. **First admin:** in the Coolify terminal of the app,
   `MPIN_VALUE=<pin> node node_modules/tsx/dist/cli.mjs --conditions=react-server scripts/users-set-mpin.ts --email <you> --role admin`.
8. **Admin scripts on the server** run the same way:
   `node node_modules/tsx/dist/cli.mjs --conditions=react-server scripts/<name>.ts` (env comes from Coolify).

Updates: merge to `main` → Coolify builds and deploys. Rollback: redeploy the previous deployment in Coolify;
for data, restore the last backup (take one before each release that adds a migration).

The older self-hosted PM2 setup (`ecosystem.config.cjs`) still works on a VPS with Node and a PostgreSQL
server: set `DATABASE_URL` to it and follow the same environment rules.

### Pre-launch checklist

- [ ] **Blocking:** the app runs behind a reverse proxy that writes X-Forwarded-For from its socket peer, port 3000 is firewalled, and `TRUSTED_PROXY` is set for the hosting (table above). Without this every per-IP limit can be dodged by sending a new X-Forwarded-For value per request, and auto-blocking stays disabled (the app logs a `[security] TRUSTED_PROXY is not set in production` warning).
- [ ] `AUTH_SECRET` is freshly generated (32+ random bytes). `ADMIN_EMAILS` is set.
- [ ] `RATE_LIMIT_MULTIPLIER` and `MAIL_TRANSPORT` are **not** set.
- [ ] SMTP is configured and a test enquiry arrives at vantiqueproperties@gmail.com.
- [ ] `/api/health` is `ok`. `/robots.txt`, `/sitemap.xml` and `/llms.txt` use the production domain (`NEXT_PUBLIC_SITE_URL`).
- [ ] Migrations applied (automatic at container start); a second `npm run db:migrate` reports nothing pending.
- [ ] Auto-blocking is on (Admin → Security shows "Auto-blocking ON", 30-minute blocks, **not** "disabled until TRUSTED_PROXY is set") and `TRUSTED_PROXY` is set, so blocks hit the real client address.
- [ ] Optional: `MEDIA_SOURCES_CONTACT_URL` set if Commons images are wanted; the `images:import` script added to `package.json`.
- [ ] `HEALTH_TOKEN` set (24+ chars) if an external monitor needs the detailed health checks.
- [ ] A weekly `npm run security:cleanup -- --apply` job is scheduled, and `BACKUP_KEEP` is set so backups are not rotated away sooner than intended.
- [ ] HTTPS is active (the app sends HSTS in production).
- [ ] A backup has been taken and a restore tested.
- [ ] Optional: `ANTHROPIC_API_KEY` (AI assistant) and `NEXT_PUBLIC_WHATSAPP_NUMBER`.
- [ ] Work through the checklist and known gaps in [docs/SECURITY.md](docs/SECURITY.md).

**CI:** GitHub Actions ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs two jobs on every push and PR:
- `test`: `npm audit`, lint, typecheck, migrations, unit + DB integration tests.
- `e2e`: production build + Playwright.

Dependabot ([.github/dependabot.yml](.github/dependabot.yml)) opens weekly dependency PRs.
