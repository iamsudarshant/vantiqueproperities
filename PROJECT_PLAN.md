# Project Plan

**Product:** MMR Real Estate Intelligence Platform (working name "MMR Property Map")
**Method:** phase by phase. Each phase covers plan, DB changes, frontend, APIs, implementation, tests, fixes, docs and a working demo. Each phase ends with owner approval.

- Phase 0 report: [docs/phase-0/PHASE_0_REPORT.md](docs/phase-0/PHASE_0_REPORT.md)
- Data source rules: [docs/DATA_SOURCES_POLICY.md](docs/DATA_SOURCES_POLICY.md)

## Owner decisions (2026-11-16)

| Topic | Decision |
|---|---|
| Phase 0 | Approved |
| Registry source | AskRera MahaRERA CSV, CC BY 4.0, with attribution |
| Geography | Full MMR: Mumbai City, Mumbai Suburban, Thane, Palghar and the Raigad MMR talukas (Panvel, Uran, Karjat, Khalapur, Pen, Alibag), plus the Navi Mumbai market zone |
| Default map layer | Ongoing + ongoing-extended projects |
| AI model | Claude Opus 5.5 (`claude-opus-5-5`); configurable via `AI_MODEL` |
| Enquiries | Email to vantiqueproperties@gmail.com. WhatsApp later |
| Maps | **Free/open source**: MapLibre GL + OpenFreeMap tiles, OSM data, Nominatim. Mapbox dropped. **3D view required** (added in Phase 2) |
| Email | Gmail/SMTP deferred: continue without it (codes print to the dev console) |
| Database | **MySQL/MariaDB (XAMPP)**, no Docker. Supabase/PostGIS dropped |
| Enrichment | Free sources only, within [DATA_SOURCES_POLICY.md](docs/DATA_SOURCES_POLICY.md) |

## Architecture

| Layer | Choice | Notes |
|---|---|---|
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind 4 | SSR for SEO pages |
| Map | MapLibre GL JS 6 + OpenFreeMap "positron" style; 3D = AWS Open Data terrain tiles + OSM building extrusions | All free, no API keys. The worker is served from `/vendor/maplibre/` (copied at install). Viewport is shareable via `#map=zoom/lat/lng/bearing/pitch` |
| API | Next.js route handlers + server actions (Node runtime) | Zod validation; role checks in code |
| Database | MySQL 8 / MariaDB 10.4+ via `mysql2` | SQL migrations in `db/migrations`; spatial side tables |
| Auth | Custom email one-time code | Hashed codes and tokens; httpOnly cookie |
| Email | SMTP via Nodemailer (Gmail App Password or any SMTP) | Prints to the dev console when unconfigured (dev only) |
| Storage | Local `public/uploads` in dev; S3-compatible (Cloudflare R2) in production | Phase 6 |
| Data pipeline | Registry importer in TypeScript (`apps/web/src/lib/importer`, shared by CLI and admin UI); Python (pandas, requests/BeautifulSoup) for Phase 8 enrichment | One import code path keeps the dry-run/publish rules identical in UI and CLI |
| AI | Claude API, Opus 5.5, tool use over read-only DB functions | Phase 10 |
| Hosting / CI | Vercel (or any Node host) + managed MySQL; GitHub Actions | CI runs lint, typecheck, unit tests, migrations, build and E2E |

### Repository layout

```
apps/web/              Next.js app (src/app, src/components, src/lib, e2e/, scripts/)
db/migrations/         SQL migrations (source of truth for the schema)
data/raw/              downloaded source files (git-ignored)
docs/                  phase reports, policies
```

## Roadmap

| Phase | Title | Key deliverables | Status |
|---|---|---|---|
| 0 | Discovery & design | Analysis, data dictionary, schema, wireframes, costs | ✅ Approved |
| 1 | Foundation | Next.js app, design tokens, MySQL schema + migration runner, email-code auth, free map shell, CI, tests | ✅ Approved |
| 2 | Data import (+ 3D map) | AskRera CSV importer (dry-run diff, provenance, QA flags), talukas/wards, pincodes → Navi Mumbai zone, developer normalisation, admin import & data-quality screens; 2D/3D map (terrain + OSM buildings) | ✅ Approved |
| 3 | Map core | Clustering, boundaries, popups, location-pending handling; **OSM name-match pilot** for coordinates, with an admin approve step | ✅ Built 2026-11-16 — awaiting review |
| 4 | Search & filters | Full-text + RERA ID search, filters, URL state, mobile filter sheet | ✅ Built 2026-11-16 — awaiting review |
| 5 | Pages & compare | SEO project, locality and developer pages, JSON-LD, sitemap, compare up to 4 | ✅ Built 2026-11-16 — awaiting review |
| 6 | Media | Uploads, rights metadata, official YouTube embeds, brochures | ✅ Built 2026-11-16 — awaiting review |
| 7 | Admin | Review queues (pins, developer grouping, conflicts), publishing, audit log, users/roles | ✅ Built 2026-11-16 — awaiting review |
| 8 | Enrichment & infrastructure | Built: Wikidata metro/rail/airport layers with status, nearby distances, OSM name-match location pipeline. **Not built yet:** developer-website fact extraction (needs a per-site robots/terms check and a list of official sites), address geocoding (needs addresses, which the registry file doesn't have), road layers | ✅ Partly built 2026-11-16 — see notes |
| 9 | CRM & accounts | Enquiry forms → email, pipeline, saved projects/searches, WhatsApp click-to-chat | ✅ Built 2026-11-16 — awaiting review |
| 10 | AI assistant | Opus 5.5 tool-use over DB, citations, refusal on unknowns, eval set | ✅ Built 2026-11-16 — awaiting review |
| 11 | Hardening | Security review, performance, accessibility, E2E expansion | ✅ Built 2026-11-16 — awaiting review |
| 12 | Deployment | Production hosting, domain, backups, runbooks | ✅ Built 2026-11-16 — awaiting review |

The owner wants the data available early. Phase 3 therefore brings forward the OSM coordinate pilot, and Phase 8's enrichment tooling can start as soon as Phase 2 data is in.

## Risks

| Risk | Mitigation |
|---|---|
| Free sources cover only part of the coordinates/prices | Honest "pending/unavailable" states; fast admin pin tool; prioritise ongoing projects of active developers |
| Portal and Google terms forbid scraping | Excluded by policy; developer sites and OSM used instead |
| Media rights | `link_only` until permission; official YouTube embeds |
| No RLS in MySQL | All data access is server-side with role checks; DML-only DB user in production; E2E tests for access rules |
| Public Nominatim/Overpass rate limits | Caching, 1 request/second, resumable jobs; self-host later if needed |
| AI cost | Opus 5.5 with prompt caching and per-user rate limits; model switchable via `AI_MODEL` |
