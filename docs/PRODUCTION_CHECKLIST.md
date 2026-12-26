# Production go-live checklist — vantiqueproperties.com (Coolify + PostgreSQL)

Tick every box before opening the site to staff and buyers. ✅ = done in the repository, ☐ = to do on the
server or by the owner. Deployment steps are in [DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md) "Production on Coolify".

## 1. Source code and secrets
- ☐ GitHub repository `iamsudarshant/vantiqueproperities` is **private**.
- ✅ No secrets in the repository: `.gitignore` excludes `.env*`, keys, keystores, backups, uploads, raw data,
  DD screenshots and the local database. A secret scan of every committed file found none.
- ✅ CI runs gitleaks on every push (`.github/workflows/ci.yml`, job "Secret scan").
- ☐ All production secrets are set as Coolify environment variables only (never in files or chat).
- ☐ Rotate any credential that was ever shared in plain text (chat, email): the Coolify API token and the
  PostgreSQL password, after go-live.
- ☐ Branch protection on `main`: pull requests + CI green before merge (GitHub → Settings → Branches).

## 2. Database (PostgreSQL)
- ✅ Schema converted (`db/migrations/000_mysql_compat.sql`, `001_baseline.sql`); migrations run
  automatically at container start, each in a transaction.
- ✅ All 320,201 rows of the MySQL database copy to PostgreSQL with every foreign key checked.
- ☐ Production `DATABASE_URL` uses the server's **internal** Postgres host (not exposed to the internet).
- ☐ The app's database user owns only its own database (no superuser).
- ☐ Data imported into production and row counts compared with the local copy.
- ☐ Automated backups: Coolify database backup schedule (daily, keep ≥ 14), plus the app's daily logical
  backup into the `/app/backups` volume.
- ☐ A restore has been tested into a scratch database (`npm run db:restore`).
- ☐ The Postgres port stays closed to the internet (verified closed on 2026-12-26).

## 3. Application configuration (Coolify env)
- ☐ `NODE_ENV=production`, `NEXT_PUBLIC_SITE_URL=https://vantiqueproperties.com` (build variable).
- ☐ `AUTH_SECRET` freshly generated, 32+ random bytes, unique to production.
- ☐ `ADMIN_EMAILS` set to the owner's admin address(es).
- ☐ `TRUSTED_PROXY=private` (Traefik on the Docker network), so per-IP limits and auto-blocking see real clients.
- ☐ `HEALTH_TOKEN` (24+ chars) if an external monitor needs the detailed `/api/health`.
- ☐ SMTP (`SMTP_HOST/PORT/USER/PASS`, `EMAIL_FROM`, `ENQUIRY_NOTIFY_TO=vantiqueproperties@gmail.com`).
  Until it's set, enquiries are stored but not emailed.
- ☐ Optional: `ANTHROPIC_API_KEY` (AI assistant), `NEXT_PUBLIC_WHATSAPP_NUMBER`, `S3_*` (off-server media).
- ☐ `RATE_LIMIT_MULTIPLIER` and `MAIL_TRANSPORT` are **not** set.

## 4. Container and hosting
- ✅ No Dockerfile: Coolify builds with Nixpacks from the repo root (`nixpacks.toml`, root `package.json`).
  Dependencies install with `--ignore-scripts`; `apps/web/start.sh` migrates, then starts Next.js.
- ☐ Coolify app: build pack Nixpacks, base directory `/`, port 3000, health check path `/api/health`,
  source = GitHub App (private repository), auto-deploy off (CI deploys).
- ☐ Persistent volumes: `/app/apps/web/public/uploads`, `/app/apps/web/var`, `/app/backups`.
- ☐ Uploaded media (`apps/web/public/uploads`, ~111 MB, 919 files) copied into the uploads volume.
- ☐ Scheduled task every 5 minutes: `node node_modules/tsx/dist/cli.mjs --conditions=react-server scripts/jobs.ts`
  (email outbox, reminders, daily backup).
- ☐ Memory limit set (≥ 1 GB recommended) so a runaway process can't starve the server.
- ☐ Auto-deploy on push to `main` enabled (GitHub App webhook), or deploys triggered by hand.

## 5. Domain, TLS and HTTP security
- ☐ `vantiqueproperties.com` and `www.vantiqueproperties.com` point to the server; Let's Encrypt
  certificates issued; `www` redirects to the apex (or the reverse, but only one canonical host).
- ✅ Security headers in `next.config.ts`: CSP, HSTS (production), X-Frame-Options, nosniff,
  Referrer-Policy, Permissions-Policy, COOP; `/admin` and `/login` are noindex + no-store.
- ☐ <https://securityheaders.com> and <https://www.ssllabs.com/ssltest/> grade A after go-live.
- ☐ The old `hello-world` placeholder app is deleted in Coolify.

## 6. Access and data protection
- ☐ First admin account bootstrapped (`MPIN_VALUE=<pin> … scripts/users-set-mpin.ts --email … --role admin`
  from the Coolify terminal); everyone else is invited from Admin → Staff.
- ☐ Staff-only data (sellable prices, possession dates, contacts, notes) checked as **not** visible when
  signed out: open a project page in a private window.
- ☐ Admin → Security shows "Auto-blocking ON" and "Your address" is your real public IP.
- ☐ The offline APK's server URL points at `https://vantiqueproperties.com`, and the APK is shared with staff only.

## 7. Quality gates
- ✅ Production dependencies: `npm audit --omit=dev` reports 0 vulnerabilities.
- ☐ CI green on `main`: lint, typecheck, unit + DB integration tests on PostgreSQL, E2E, production build,
  secret scan; the `deploy` job then ships `main` to Coolify (repository secret `COOLIFY_TOKEN`).
- ☐ Smoke test on production: home, map, a project page, search, compare, contact form (enquiry arrives),
  staff login, admin dashboard, lead create/edit, media upload, offline-app sync.
- ☐ `/robots.txt`, `/sitemap.xml` and `/llms.txt` use the production domain.

## 8. Monitoring and operations
- ☐ Uptime monitor on `https://vantiqueproperties.com/api/health` (UptimeRobot / Better Stack, free tier).
- ☐ Coolify notifications (email or Telegram) for failed deploys and stopped containers.
- ☐ Admin → Launch checklist shows a recent job heartbeat and backup.
- ☐ Weekly `scripts/security-cleanup.ts --apply` scheduled task (keeps 90 days of security events).
- ☐ Rollback rehearsed: Coolify → Deployments → redeploy the previous image, or `rollback_application`.
  Database: restore the last backup (migrations only add; take a backup before every release that has a
  new migration).

## 9. Future updates
- Code: branch → PR → CI → merge to `main` → Coolify deploys automatically (migrations run on start).
- Schema: add `db/migrations/NNN_description.sql` (new number, never edit an applied file).
- Docs for the database layer: [docs/POSTGRES.md](POSTGRES.md).
