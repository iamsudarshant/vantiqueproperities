# Handover

A one-page index for whoever takes over MMR Property Map. Start here, then follow the links.

## What it is

A public website that maps the MahaRERA-registered real-estate projects of the Mumbai Metropolitan Region (MMR). Every fact carries its source and date. The site also has:
- search and filters, project/developer/area pages and compare;
- an enquiry form with a staff pipeline;
- an optional AI assistant that answers only from the database;
- an admin area for importing registry data, reviewing locations and entering sourced facts.

Registry data: the AskRera analysis of MahaRERA filings (CC BY 4.0), 22,674 MMR registrations as of the November 2026 snapshot.

## Architecture in brief

| Layer | Choice |
|---|---|
| App | Next.js 16 (App Router), React 19, TypeScript, Tailwind 4. One Node process serves the pages, API routes and server actions |
| Database | MySQL 8 / MariaDB 10.4+ via `mysql2`. The schema lives in plain SQL migrations (`db/migrations`), applied by `npm run db:migrate` |
| Map | MapLibre GL + OpenFreeMap tiles (free, no key); 3D terrain from AWS Open Data; boundaries from OSM; stations and airports from Wikidata |
| Auth | Own email one-time-code sign-in; hashed codes and session tokens; four roles (user, agent, editor, admin) |
| Email | SMTP via Nodemailer (sign-in codes, enquiry notifications) |
| Media | Local `public/uploads`, or S3-compatible storage (e.g. Cloudflare R2) |
| AI | Anthropic Claude (`AI_MODEL`, default `claude-opus-5-5`) with read-only tools over published data |
| Hosting | Designed for one VPS with Node + MySQL + Nginx + PM2. Vercel is possible with caveats |
| CI | GitHub Actions: lint, typecheck, audit, unit + DB integration tests, E2E against a production build. Dependabot weekly |

Full decisions and the roadmap: [PROJECT_PLAN.md](../PROJECT_PLAN.md).

## Where things live

| Path | Contents |
|---|---|
| `apps/web/src/app/` | Pages and routes: public (`/`, `/projects/[slug]`, `/developers`, `/areas/...`, `/compare`, `/assistant`, `/account`, `/login`), `admin/`, `api/` |
| `apps/web/src/lib/` | Server logic: `auth.ts`, `authz.ts`, `db.ts`, `env.ts`, `importer/`, `locations.ts`, `admin-projects.ts`, `enquiries.ts`, `assistant.ts`, `media.ts`, `storage.ts`, `rate-limit.ts` |
| `apps/web/src/components/` | UI components (map, explore, project, admin) |
| `apps/web/scripts/` | CLI jobs: migrate, registry import, OSM locate, boundaries, infrastructure, backup, AI eval, E2E helpers |
| `apps/web/e2e/` | Playwright tests and the committed CSV fixture |
| `db/migrations/` | SQL migrations, the source of truth for the schema |
| `design-system/` | Design tokens and UI rules |
| `data/raw/` | Downloaded source files (git-ignored; re-download them) |
| `backups/` | Database dumps (git-ignored; they contain personal data) |
| `.github/` | CI workflow and Dependabot config |

## Documents

| Need | Read |
|---|---|
| Run locally, configure, deploy to production | [DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md) |
| Day-to-day operations, restores, incidents | [RUNBOOK.md](RUNBOOK.md) |
| Using the admin area (owner, editors, agents) | [ADMIN_GUIDE.md](ADMIN_GUIDE.md) |
| Public help text | [USER_GUIDE.md](USER_GUIDE.md) |
| Security model, known gaps, pre-launch checklist | [SECURITY.md](SECURITY.md) |
| Which data sources are allowed | [DATA_SOURCES_POLICY.md](DATA_SOURCES_POLICY.md) |
| Schema, fields and confidence rules, API | [DATABASE_SCHEMA.md](../DATABASE_SCHEMA.md), [DATA_DICTIONARY.md](../DATA_DICTIONARY.md), [API_DOCUMENTATION.md](../API_DOCUMENTATION.md) |
| What was built, test results, bugs fixed | [DEVELOPMENT_PROGRESS.md](../DEVELOPMENT_PROGRESS.md) |

## Run, test, deploy (short version)

All commands run from `apps/web`.

```bash
npm install && cp .env.example .env.local    # fill in DATABASE_URL and AUTH_SECRET
npm run db:migrate && npm run dev            # http://localhost:3000

npm run lint && npm run typecheck && npm test                                 # unit tests
TEST_DATABASE_URL=mysql://root@127.0.0.1:3306/vpapp_mmr_test npm test         # + DB integration tests
npx playwright install chromium && npm run e2e                                # E2E: resets vpapp_mmr_e2e_test, builds, serves on :3100
```

The test databases must end in `_test`; they are dropped and recreated each run. Production deployment uses `npm ci && npm run build && pm2 start ecosystem.config.cjs`. The full steps are in [DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md).

CI runs on every push to `main` and on every PR, once the repo is pushed to GitHub. No GitHub remote existed at handover.

## Credentials and decisions still needed

| Item | Why | Where it goes |
|---|---|---|
| **Hosting + domain** | Not provisioned. Needs a VPS (2 vCPU / 4 GB is enough) or a Vercel + managed MySQL setup, plus a domain with DNS and TLS | Server; `NEXT_PUBLIC_SITE_URL` (rebuild after changing it) |
| **SMTP** | Without it, production cannot send sign-in codes, so **nobody can sign in**, and no enquiry emails are sent. For Gmail: an App Password for vantiqueproperties@gmail.com | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM` |
| **Anthropic API key** (optional) | Turns on the AI assistant. Set a spend limit in the Anthropic console | `ANTHROPIC_API_KEY` (and optionally `AI_MODEL`) |
| **S3/R2 bucket** (optional; required on Vercel) | Persistent media storage off the app server | `S3_*` |
| **WhatsApp / call number** (optional) | Floating WhatsApp and call buttons (default +918898106409) | `NEXT_PUBLIC_WHATSAPP_NUMBER`, `NEXT_PUBLIC_CALL_NUMBER` (rebuild) |
| **GitHub repository** | CI and Dependabot only run once the code is pushed | — |
| Owner's admin email(s) | Admin role at first sign-in | `ADMIN_EMAILS` |

Generate a fresh `AUTH_SECRET` for production. Never commit any of these values.

## Known limitations

From [DEVELOPMENT_PROGRESS.md](../DEVELOPMENT_PROGRESS.md) and [SECURITY.md](SECURITY.md):
- **No project pins are on the public map yet.** The OSM name-match job (`npm run geo:osm-locate`) needs the public Overpass API, which was down during the build. Its candidates then need approval in Admin → Location review. Editors can also place pins by hand.
- **Taluka boundaries:** 9 of 25 (OSM has no matching relation for the rest).
- **Prices, configurations and photos** exist only where editors enter them with a source. Portal scraping is excluded by policy.
- **Enrichment:** developer-website fact extraction and address geocoding were not part of phases 3–12. The `/admin/enrichment` page is being added separately and is new; verify its state before relying on it. Road and highway layers are not built.
- **Phases** of one project stay separate until an editor groups them.
- **The rate limiter is in memory**, so run one instance. Several instances need a shared store.
- **Security gaps** to close before or soon after launch: agent enquiry-update scope, no privacy notice page, no data-retention or deletion tooling, and the `X-Forwarded-For` proxy setting. See [SECURITY.md](SECURITY.md#known-gaps-and-limitations).
- **Phases 3–12 are awaiting the owner's review.**

## Recurring operations

| When | Task | Who |
|---|---|---|
| Daily | `npm run db:backup` (scheduled); copy backups off the server weekly | Ops |
| Weekly | Admin → Location review; Admin → Enquiries (status, notes, assignment) | Editors, agents |
| Weekly | Review and merge Dependabot PRs when CI is green | Developer |
| Monthly, or when AskRera publishes | Registry refresh: Admin → Imports → dry run → publish | Admin |
| When Overpass is reachable | `npm run geo:osm-locate`, then review the candidates | Developer + editor |
| Quarterly | `npm run geo:infra -- --refetch` (stations, airports); test a backup restore; review staff accounts and roles | Developer / admin |
| Monthly | Check Anthropic spend (if enabled) and `pm2 logs` for errors; check `/api/health` monitoring | Ops |

Details: [RUNBOOK.md](RUNBOOK.md).
