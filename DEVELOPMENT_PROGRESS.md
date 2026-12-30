# Development Progress

| Phase | Status | Date | Notes |
|---|---|---|---|
| 0 — Discovery & design | ✅ Approved | 2026-11-16 | [Report](docs/phase-0/PHASE_0_REPORT.md) |
| 1 — Foundation | ✅ Approved | 2026-11-16 | See below |
| 2 — Data import (+ 3D map) | ✅ Approved | 2026-11-16 | See below |
| 3–12 | ✅ Built in one pass (owner: "start all phases"), **awaiting review** | 2026-11-16 | See below |
| Production-ready pass (RBAC lock, CRM, SEO, performance, security) | Built and integration-tested, **awaiting owner review** | 2026-11-23/24 | See below and [docs/PRODUCTION_READY_REPORT.md](docs/PRODUCTION_READY_REPORT.md) |
| Production-ready round 2 (public lock everywhere, anonymous-only anti-scraping, auto-block on, image sources) | Built, integrated, reviewed and fixed; **awaiting owner review** | 2026-11-24 | See below and report §I |
| Field editing (GPS pin, photos/videos/documents, site contacts, configurations, new projects) | Built and tested; **awaiting owner review** | 2026-12-16 | See below and [docs/GAP_ANALYSIS.md](docs/GAP_ANALYSIS.md) |
| Owner points 1–4 (prices, staff-only login, possession, offline sync), website editing with MPIN, staff notes, optional server in the app | Built and tested; APK rebuilt; **awaiting owner review** | 2026-12-16 | See below |
| Mumbai Property Exchange import (prices, pins, addresses, photos, floor plans, videos, documents, new projects) | Built and tested; collection running hourly (MPE rate limit) | 2026-12-17 | See below and [docs/MARKET_DATA.md](docs/MARKET_DATA.md) |

## 2026-12-30: Full MahaRERA export import, blog upgrade, 12 posts

- `npm run import:maharera-export` now reads all of `projects/extracted_data` (registrations as of 2026-12-24 and 21,200 detail files) and is safe to re-run. Local result: 2,424 new and 5,786 changed registrations, details for 20,253, projects with a location 1,503 → 8,845 of 25,098, 732 more in Location review.
- `npm run locations:recover` (new; dry run unless `-- --publish`) finds more locations from the same files and OpenStreetMap: another registration of the same project or plot, the same promoter in the same village, a named street, or a geotag typed as degrees-minutes-seconds. Local result: 2,751 new locations and 23 wrong pins found (5 of them in the sea; 14 moved, 9 cleared). 11,956 of 25,098 located, 0 in the sea.
- Owner decision 2026-12-30: the rest are placed at the middle of their PIN code or locality (`locations:recover -- --area`), labelled approximate. **25,018 of 25,098 are on the map**: 12,095 at the site or street, 12,923 area pins (±1.5-8 km); 80 have no usable PIN code. Rules: `src/lib/area-pin.ts`, docs/PINS.md. The map feed limit went from 20,000 to 50,000 pins.
- Approving a candidate or placing a pin now refuses points in the sea and points rounded to a tenth of a degree (`src/lib/geo/coast.ts`, `assertInMmr`). The sea pins came from approving low-score candidates in Location review.
- Geotags skipped: not filled in (0,0) or outside MMR 6,651; same placeholder point in several PIN codes or used by 5+ promoters 3,634; too far from the PIN code 836; imprecise 90. Existing locations were not moved.
- Not imported on purpose: PAN, Aadhaar, phone, e-mail, home addresses, photos, account numbers, names of partners, individual landowners and complainants. Complaints and cases are `pending` review.
- Data caveats for anyone doing statistics: MahaRERA's August 2026 order moved most ongoing projects by four months (120 to 122 days), and `total_units` is missing for most completed projects, so filtering on units overstates delays.
- Blog: migration 005 (category, tags, search fields, featured, view count), Admin → Blog, topic filter, contents list, related posts, share links, tables and images in posts. 12 posts in `apps/web/content/blog`, published with `npm run blog:seed`.
- Production still needs: deploy (runs migration 005), then the import and `blog:seed -- --publish` against the production database.

## 2026-12-17: Mumbai Property Exchange import (owner permission)

### Built
- MPE is now a **public** source ("Mumbai Property Exchange, checked <date>"), with the owner's permission recorded in `source_registry` / `sources` (migrations 043–045).
- The MPE extractor also reads **coordinates, street address, unit count, amenities, photos, floor plans, MP4 videos, YouTube ids and PDFs**, taking only the project's own files.
- The collector queues **map pins** (applied by `locations:auto-approve`), fills **empty** address / PIN / units with provenance, and lists **new MMR projects** (unknown MahaRERA numbers) in Admin → Market for a draft or a dismissal.
- `npm run mpe:media` imports the media as `licensed`, credited to MPE, through the staff upload pipeline.
- `scripts/mpe-drip.sh` runs pages and then media once an hour until done, because MPE allows about 40 requests before HTTP 429.

### First results (before the rate limit)
- 42 pages read, 20 projects matched by RERA number, 43 public price rows, **16 new map pins** (977 → 993 projects located, all checked against locality and PIN), 13 empty fields filled.

### Public web archive (no requests to MPE)
- `npm run mpe:archive` copies archived MPE pages from Common Crawl into the page cache, keeping each page's capture date; `market:collect -- --cache-only` then processes them without contacting MPE. 6,622 pages came from 16 of 23 crawls (7 were temporarily unavailable; retry with `--crawls`).
- Results: 825 projects matched by RERA number, **507 pins applied** (993 → 1,500 located), 461 empty fields filled, 34 new MMR projects listed for review.
- MPE pins are checked against other projects in the same PIN code (`npm run mpe:pin-recheck`). 23 pins more than 8 km away were removed and their candidates rejected. Since then, such pins are never auto-applied. **1,477 projects are located.** 65 MPE pins had too few neighbours to check.

### Database repair (2026-12-17)
- Four MariaDB system tables were broken ("doesn't exist in engine"): `mysql.innodb_table_stats`, `innodb_index_stats`, `gtid_slave_pos`, `transaction_registry`. They were recreated from MariaDB's own definitions; the original files are in `data/backups/mysql-system-*`. Our triggers were checked and work.
- Not repaired, pending the owner: 4 tables in the separate `employee_registration` database (`applications`, which has a trigger, plus `application_logs`, `application_status_history`, `document_uploads`).

### Verified
- Adapter tests: 10 pass (new tests for location, media and non-MMR coordinates). Market tests: 95 pass. Types and lint are clean.
- The media store path was checked on the e2e database: WebP, `licensed`, public, credited.
- A public project page shows "₹35 L – ₹57 L · Mumbai Property Exchange, checked 12 Nov 2026".

## 2026-12-16 (round 3): prices, staff-only login, possession, offline sync, website editing, notes

### Built
- **Prices** (migration 041): one builder asking price (public) plus an optional sellable price (staff only) per configuration, in whole rupees ("1,10,00,000" or "1.1 Cr"). Old ranges became the asking price.
- **Sign-in is for staff only.** Buyers request a consultation at `/consultation` (name, mobile, optional email) and save projects on their own device at `/saved`. Staff sign out from Your account (name in the header) or the phone menu.
- **Possession and soft-possession dates** (staff only), editable in the admin editor and the offline app.
- **Offline sync API** `/api/offline/*` (docs/OFFLINE_SYNC_API.md): device sign-in with the website MPIN, idempotent change queue, change feed for project data, leads, chunked uploads. Admins sign out lost devices under Admin → Users.
- **Offline app:** the server address is optional (Skip uses the data in the APK; adding a server later and signing in pulls the latest data). Staff edit configurations, prices, possession, pins, contacts, photos and documents, and log walk-in leads offline. "Forgot PIN" needs the admin master PIN (stored hashed).
- **Editing from the project page:** signed-in staff see "Edit whole project" and per-section Edit buttons; editing asks for the MPIN (a sign-in counts for 30 minutes). The header Admin button shows on every screen size.
- **Staff notes on projects** (migration 042): any staff member adds; only signed-in staff see them; only admins delete (soft delete, audited).
- **Layout:** automated check at 360/412/768/1024 px (`e2e/layout-audit.spec.ts`). Fixed: staff header at 768 px, the leads board and the project editor overflowing on phones (screen-reader-only elements widened the page).

### Verified
- `npm run lint` clean; `npm test` 1,311 unit tests pass; offline API integration test (7 checks, `TEST_DATABASE_URL`) passes. It caught and fixed a bug where offline walk-in leads failed.
- Full e2e run: 20 failures, all from this round's intended changes (buyer sign-in, titles, new price fields, agent rights) plus the missing staff Sign out button, the overflow fixes above, and test data leaking between specs. All affected specs were fixed and pass on desktop and phone.
- Offline app: 34 unit tests pass; first-run Skip → PIN → list checked in a headless browser.

### Data refresh before the APK (two agents, policy-approved sources only)
- Map pins: no new candidates. The OpenStreetMap Overpass mirrors were mostly down (19 of 45 tiles fetched; the script writes only with all tiles). Wikidata found nothing new; almost no pending project has a street address for Nominatim. Re-run `npm run geo:osm-locate -- --max-minutes=40` later; it resumes from the cache.
- Developer websites (26 of 32 approved sites allowed by robots.txt): 23 new facts (18 configurations, 2 RERA links, 1 price, 1 address, 1 location), 1 site pin, 22 project images, 5 floor plans, 4 logos.
- Applied under the owner's standing decisions (`scripts/approve-refresh-2026-12-16.ts`, audited, backup `vpapp_mmr-20261216-130543.sql.gz`): all 23 facts, 22 images and 5 floor plans; the pin via `locations:auto-approve` (977 projects now located). The 4 logos (L&T, Raymond, Piramal, Ajmera) were approved on the owner's instruction; the Ajmera logo serves 6 Ajmera group companies.
- APK rebuilt from this data: `offline-app/release/VantiqueOffline-2026-12-16.apk` (99 MB; 22,674 projects, 339 media files).

## 2026-12-16 (round 2): high-severity gap fixes

- **Staff invites (A1).** Admins can add staff under Admin → Users → **Add a staff member**: name, email and/or mobile, role (agent, editor or admin) and a temporary MPIN. The account must choose its own MPIN at first sign-in. A welcome email (without the MPIN) is sent when SMTP works. Duplicate accounts and weak MPINs are refused. Audited as `user.create_staff`.
- **Email outbox (C1, A2, C3).** New `lib/outbox.ts` and `scripts/jobs.ts` (`npm run jobs:run`, or `--loop` for PM2), plus migration 040.
  - Failed sales-inbox lead emails are retried with backoff: 5 min up to 6 h, at most 10 attempts.
  - Reminders are generated for every active staff member.
  - Each staff member gets one email per run listing their unread notifications.
  - Nothing is marked as sent unless SMTP is configured (or the explicit test console transport is used).
  - SMTP calls now time out after 10–20 s.
- **Launch checklist (E1, S2).** `/admin/launch` (admin only) covers company settings plus live checks: staff accounts, unsent lead emails, outbox heartbeat, last backup, off-site copy, SMTP, ffmpeg, DB user not root, and TRUSTED_PROXY. Admins see a banner on the dashboard while required items are open.
- **Backups (O2).** The jobs script takes a daily backup into `backups/daily`, keeping 30 (manual backups in `backups/` are never rotated). It copies backups and `public/uploads` to `BACKUP_COPY_DIR` when that is set. Scheduling: `scripts/register-jobs-task.ps1` (Windows) or the PM2 app `mmr-jobs` in `ecosystem.config.cjs`.
- **Offline app lock (S1).**
  - The app asks for a 6-digit PIN (PBKDF2, salted) at every start and after 2 minutes in the background.
  - Repeated wrong PINs trigger an escalating lockout.
  - Data loads only after unlock.
  - Each build expires after 120 days (`EXPIRY_DAYS`).
  - The APK must be rebuilt (`npm run apk`) for phones to get it.
- **Git (O1).** `.gitignore` now excludes `apps/web/.next-*/` and `data/projects-extract/`.
- **Verified.**
  - tsc and eslint are clean.
  - Unit tests: 1,261 pass, including 16 new tests in `src/lib/launch-gaps.test.ts`.
  - CRM and security integration tests: 41 of 41 pass on the e2e DB.
  - The outbox retry was exercised on the e2e DB.
  - The jobs script was run once on `vpapp_mmr`: outbox OK, and an 11.3 MB backup was written to `backups/daily`.
  - Offline app: 7 lock tests pass and the web build passes.
  - New E2E spec: `e2e/admin-launch-gaps.spec.ts`.
- **Migration 040** was applied to `vpapp_mmr` (additive) and followed by backup `backups/vpapp_mmr-20261216-082707.sql.gz`. It was also applied to the e2e DB.

## 2026-12-16: field editing for staff

### What staff can now do
Staff with an Agent login or above can edit a project's field data, and every change goes live straight away and is audited. Publishing, registry, legal and status fields remain editor-only.

1. **Location.** Set the pin from device GPS (keeps the best fix for 15 s; ±accuracy is saved and noted as evidence), by clicking the map, by dragging the pin, from coordinates, or by address search.
2. **Photos, videos and documents.**
   - Add them by upload, the phone's camera, or the in-app camera and recorder.
   - Edit title, type and visibility; reorder; set the cover; delete; retry a failed video.
   - Uploads go in resumable chunks of up to 8 MB (`/api/admin/uploads`), each checked by its file bytes.
   - Photos are stored as WebP (max 2560 px, location metadata removed).
   - Videos are stored as H.264 MP4 (CRF 24, preset slow, max 1080p / 30 fps, faststart) with a poster frame, encoded in a background queue.
   - Test: a 43.7 MB clip became 8.48 MB at 1080p.
   - Price sheets, payment plans, approvals and legal documents are always staff-only.
3. **Site contacts** (Sales Manager, Resource Team, Site Head, CRM, Channel Partner, …). Staff only, never shown on public pages; phone and email are redacted in the audit log.
4. **Structured configurations.**
   - Standard: 1 RK, Studio, 1–6 BHK including the .5 sizes, plus Penthouse, Row house, Plot, Shop, Office and Showroom.
   - Converted, for example 2 BHK converted from 1.5 BHK.
   - Jodi of 2 or 3 units, for example 1 BHK + 2 BHK.
   - Optional units available and notes.
5. **New project for the same developer or builder** (`/admin/projects/new?from=<id>`). It stays a draft until an editor publishes it.

### Technical changes
- Migration `039_field_editing.sql` was applied to `vpapp_mmr` after taking backup `backups/vpapp_mmr-20261215-203853.sql.gz`.
- `/uploads/[...key]` now serves files uploaded after `next start`, with Range support for video. Previously they returned 404 until a restart.
- Security headers now allow the camera and microphone for this site only (`camera=(self)`, `microphone=(self)`), and the CSP allows `media-src 'self' blob:`.

### Verified
- `tsc` and `eslint` are clean.
- Unit tests: 1,244 pass, including the new `lib/field/field.test.ts`.
- E2E: `phase1`, `phase3-10-flows` (updated) and the new `field-editing` spec pass on desktop and mobile.
- A manual production-build run as an agent and then an editor covered every flow. Contacts did not leak to the public page, and there were no console errors.

### Known limitations
- The in-app camera (`getUserMedia`) needs HTTPS or localhost. The phone's own camera button works on plain HTTP.
- The server needs `ffmpeg` and `ffprobe` on PATH, or `FFMPEG_PATH` / `FFPROBE_PATH` set. Without them a video shows "Compression failed" with a retry button.
- Optional tuning variables: `VIDEO_CRF`, `VIDEO_PRESET` and `VIDEO_MAX_DIM`.
- Upload sessions and video input are stored under `apps/web/var/`, which git ignores.
- The video queue runs in memory, so run one server instance. Queued videos resume when their project is opened again.
- See `docs/GAP_ANALYSIS.md` for everything that is still open.

## 2026-11-24: production-ready round 2

Owner decisions of 2026-11-24: (1) the public lock applies on every page and API with project data, using the same admin-configurable registry; (2) anti-scraping applies to signed-out visitors only, with `TRUSTED_PROXY` set up for deployment; (3) auto-block on: 30-minute blocks, blocked again on a repeat, grouped per offender in the admin panel; (4) cleanup of stale servers and scratch DBs (done by the lead). Plus: find ways to get real project images from trusted sources. Full report: [docs/PRODUCTION_READY_REPORT.md](docs/PRODUCTION_READY_REPORT.md) §I.

| Area | Delivered |
|---|---|
| Public lock on all surfaces | `src/lib/access.ts`: `accessResolver` (one cached rule read per request, per-project resolution), `cardFields`, `redactCard(s)`, `redactMapProps`, `redactFeatures`, `publicFilters`, `searchScope`, `listCacheControl`; new keys `lists` and `lists.mapPins`. Enforced in `/api/projects*`, `/api/search/suggest`, home, `/projects`, `/areas/*`, `/developers*`, `/builders/[slug]`, `/compare`, `/account`, `lib/assistant.ts`. Public caps: 50 pages on every list (`lib/public-list.ts`, `ListLimitNotice`), 100 full map cards per request, slim pins need `view` (max 1000), daily card budget 3000/address and 6000/customer account (`lib/security/card-budget.ts`). Filters, facets and search that would reveal locked values are dropped for the public |
| Anonymous-only anti-scraping | `lib/security/session.ts`: the proxy validates `vp_session` (cached, budgeted, timed out, fail-closed to anonymous); signed `x-vp-session` marker; signed-in visitors exempt from gate limits, risk and auto-block. `TRUSTED_PROXY` presets `loopback`, `private`, `cloudflare`, `vercel`; right-most-untrusted X-Forwarded-For; startup and admin warnings. All counters and blocks keyed by IPv4 address or IPv6 /64 (`ipKey`) |
| Auto-block | Migration 036 (`security_block_incidents`, `auto_block_minutes=30`, auto-block on). 30-minute blocks, repeat number, detailed incident; refused in production without `TRUSTED_PROXY`; shared-address (CGNAT) detection; per-network and per-minute flood caps; manual and auto rules loaded separately. Admin → Security → Blocked visitors: grouped per offender, by /24 and by user agent, with Unblock now / Block permanently / Mark as allowed |
| Image sources | [docs/IMAGE_SOURCES.md](docs/IMAGE_SOURCES.md); migration 037; `scripts/images/import.ts` (dry run by default) and `src/lib/media-sources/*` (developer sites, YouTube thumbnails, brochure PDFs, Wikimedia Commons; Openverse and Mapillary skipped by robots.txt); `/admin/media-sources` review page; licence and source links on the project page |
| Performance | `MapView` badge drawing reuses one 2D context per size (`willReadFrequently`): `getImageData` 456 ms → 46–81 ms, canvases 40 → 2. Pixel-ratio re-clamp ruled out as the cause of the `/` regression. `scripts/perf/vitals.mjs --no-coop --paths=` |
| Fixes found in integration | Rule cache on `globalThis` (a saved override reached `/api/projects` up to 60 s late); admin tables 877 px wide on phones; block-list reload timeout; `phase3-10-flows.spec.ts` seeds its own fixture; per-project e2e enumeration address |
| Code review | 3 high, 5 medium, 5 low findings, all fixed or partly fixed the same day (report §I.3) |

### Verification

- Live DB `vpapp_mmr`: backup `backups/vpapp_mmr-20261124-074805.sql.gz`, then 036 and 037 applied; second migrate "No pending migrations" (integration). Settings now `auto_block_enabled=1`, `auto_block_minutes=30`, `auto_block_loopback=0` (re-read by the docs step).
- `npx tsc --noEmit`: exit 0 (integration, review fix step, docs step).
- Full unit suite after the review fixes: 97 files passed, 21 skipped; **1204 tests passed**, 111 skipped, 0 failed (review fix step; re-run by the docs step with the same result).
- DB integration tests on scratch `_test` DBs: 13 files / 67 tests (integration); 14 + 8 after the review fixes (review fix step).
- Full Playwright suite before the review fixes: **190 passed, 1 failed, 3 did not run, 17 skipped** of 211 (integration). The one failure is `dossier-admin` "manual checks": the owner's `VPapp/projects/` folder is in the Recycle Bin.
- After the review fixes: full suite stopped at 40/213 (review fix step); targeted run of the six affected specs (`public-access-surfaces`, `maps-search`, `security`, `directory`, `rbac-project-lock`, `public-access`; desktop + mobile) by the docs step: **78 passed, 6 skipped, 0 failed**.
- Fetch checks on an e2e build (integration) and live anonymous checks on :3000 (review fix step) confirmed the lock, caps, session exemption, 30-minute block, expiry and repeat block.

### Known limitations

- **Restore `C:\xampp\htdocs\VPapp\projects`** from the Recycle Bin (deleted 2026-11-24 12:51, cause unknown); `dossier-admin.spec.ts` fails until then.
- **Set `TRUSTED_PROXY` before launch**: without it production refuses auto-blocks and per-IP limits can be dodged.
- Owner to confirm: card budgets (3000 / 6000 per day); automatic deactivation of abusive customer accounts; archiving old block incidents.
- `images:import` npm script not added (package.json off-limits); `--apply` not run on `vpapp_mmr`; Commons needs `MEDIA_SOURCES_CONTACT_URL`.
- Whole-MMR slim pins still come back in one request (public by owner decision); relevance order uses completion when completion is locked globally.
- `/` long tasks still above the round-1 baseline in the headless lab; COOP not checked in a real desktop Chrome or on a phone.
- Counters (limits, risk, card budgets) are in memory, per process.

## Production-ready pass (2026-11-23 to 2026-11-24)

Plan: [docs/PRODUCTION_READY_PLAN.md](docs/PRODUCTION_READY_PLAN.md). Full delivery report with the acceptance checklist: [docs/PRODUCTION_READY_REPORT.md](docs/PRODUCTION_READY_REPORT.md). Owner defaults applied: hero shows taluka/district; public JSON-LD has no geo/street/postcode; brochures public; editors keep full CRM access; Kanban rules as planned; no auto-assignment; buyer dedupe by phone; in-app notifications only; `TRUSTED_PROXY` unset by default; auto-block log-only; 90-day dry-run cleanup that never touches sessions/auth_otps; AI crawlers allowed; minimal anonymous `/api/health`; no HSTS preload.

| Area | Delivered |
|---|---|
| RBAC project-page lock (F1, F2) | `src/lib/access.ts`: `canSeeFullDossier`, `homeForRole`, `safeNext`, and a registry of 39 sections/fields with a resolver (per-project override > global > default, 60 s cache, locked defaults if the table is missing). The project page fetches and renders only public modules for visitors; locked modules/fields are placeholders. Staff get the full dossier and no enquiry form; `submitEnquiry` refuses staff. Sign-in lands each role on `safeNext(next) ?? homeForRole(role)` |
| Admin-controlled public access (F11) | Migration 034 `public_access_rules`; Admin → Public access (global) and a per-project panel in the project editor; audit `access.rule.set` / `.reset`; sensitive unlocks need confirmation |
| CRM (F3, F4, F9) | Migration 032 (+ 035 data fix). Buyers, leads (= enquiries), stage history, contact log, follow-ups, site visits, negotiations, closing checklist, in-app notifications. Dashboard cards for admins/editors, agent dashboard for agents, grouped admin nav with unread badge. Kanban with native drag-and-drop plus a "Move to" select, optimistic updates with rollback, server-side transition rules and stale-move rejection. `/admin/enquiries` redirects to `/admin/leads`. `lib/audit.ts writeAudit()` with PII redaction. Two staff JSON APIs |
| SEO (F6) | JsonLd escaping fixed; Organization + WebSite JSON-LD; project JSON-LD/metadata/FAQ helpers built from public facts only; visible public FAQ; robots groups (incl. AI crawlers); sitemap adds `/projects`, `/areas` and `lastModified`; new `/llms.txt` |
| Performance (F7) | ProjectMap lazy (`next/dynamic`, IntersectionObserver); MapView DPR clamp, resize-only moveend skip, setData guard; Explorer/ResultCard memoisation; Collapsible synthetic resize removed; blur removed on fixed layers; `cache()` for getProject and getCurrentUser; `scripts/perf/vitals.mjs` |
| Security (F8) | Migration 033; global gate `src/proxy.ts`; trusted-proxy IP rules; sliding-window limiter; verified crawlers; risk score; log-only auto-block; block/allow list; buffered security events; Admin → Security; hardened headers; minimal health; API caps and limits; `scripts/security-cleanup.ts` |

### Verification

Run by the integration step on 2026-11-23 (reported, not re-run here unless stated):
- Live DB `vpapp_mmr`: `npm run db:backup`, then `npm run db:migrate` twice: both runs "No pending migrations" (032–034 had been applied right after an earlier backup). 035 was applied later by the review-fix step.
- `npx tsc --noEmit` exit 0; `npx eslint src scripts e2e` exit 0.
- Opt-in DB integration tests on scratch `_test` databases: `crm/leads.integration` and `security.integration` passed (12/12; after the review fixes 10/10 and 5/5).
- Full Playwright suite against a production build (port 3101, fresh e2e DB, desktop + mobile): **170 passed, 17 skipped, 0 failed**. The 13 failures of an earlier run were fixed: most were spec issues, and one was a real bug (the admin nav made every mobile admin page 1513 px wide instead of 412 px).
- Anonymous leak check (HTML + RSC) on two live projects and a seeded fixture: none of the forbidden strings; MahaRERA, RERA id, `Locked` and `id="enquire"` present. robots, sitemap, llms.txt, home JSON-LD, Googlebot 200, `/admin` headers, health, CRM API 404 and static/robots bursts all checked with curl.

After the code review, the fix step re-ran `tsc` (pass), `npm test` (1115 passed), the two integration files (10/10, 5/5) and e2e for security, seo, content-pages and crm (63 passed, 0 failed). Its run of phase3-10-flows / public-access / rbac-project-lock stopped at a timeout after 58/115 tests with one desktop failure (`explore: filters drive URL + list`) that was not re-checked.

Run by the documentation step on 2026-11-24:
- `npx tsc --noEmit`: exit 0.
- `npm test`: 91 files passed, 20 skipped; **1115 tests passed**, 107 skipped (opt-in), 0 failed.
- Perf "after" probe (`scripts/perf/vitals.mjs`, production build on :3200): `docs/perf/after.json`, `docs/perf/after-build.txt`, plus a diagnostic run with COOP disabled in the browser (`docs/perf/after-coop-disabled-lab.json`). Results and caveats in the report.

### Known limitations

As of round 1. Round 2 (above) resolved the explore-filter failure, the policy scope, the cookie validation, log-only auto-block and the stale servers; the status of each item is in report §I.6.

- **Full e2e was not re-run after the review fixes.** The last full green run (170/0) predates them; one explore test failed in the partial post-fix run and is unexplained.
- **Perf regressions found in the lab, not yet fixed:** with COOP `same-origin`, headless Chromium on this PC waits about 6 s for a new renderer process on every first navigation (FCP/LCP about 6.2 s on all five pages); with COOP disabled in the browser the numbers are back near baseline. On `/` main-thread long-task time rose from 423 ms to about 1.5 s on load and from 0–65 ms to about 2.2–2.5 s during the zoom sweep. Neither has been root-caused or checked in a real desktop browser.
- The public-access policy covers `/projects/[slug]` only; `/compare`, the map/card APIs and `lib/assistant.ts` still expose address, coordinates and units (owner decision 1).
- The `vp_session` cookie is not validated in the proxy (5x page budget for anyone who sends one). Without a reverse proxy that overwrites X-Forwarded-For, per-IP limits can be dodged.
- Auto-block insertion is unit-tested only; it ships log-only. The 300-request auto-block acceptance check cannot pass under owner default 10.
- The YouTube embed under COOP/CORP has not been checked in a browser test.
- No staff-session smoke test on the live dev server (staff views are covered by e2e on the test DB).
- Stale test servers from earlier steps still run on :3100, :3101 and :3102 (not stopped by the agents; `npm run e2e` needs :3100 free). Scratch `_test` databases were left in place.
- `scripts/backup-db.mjs` keeps 14 backups by default and deletes older ones.

## Phases 3–12 (built 2026-11-16)

| Phase | Delivered |
|---|---|
| 3 Map core | Clustered project pins (verified/approved locations only) with popups. District + taluka boundary layers (OSM via Nominatim). OSM name-match pipeline (`geo:osm-locate`) feeding **Admin → Location review**: approve/reject, bulk-approve high confidence (admin only). Manual verified pins with evidence in the project editor. A verified pin is never replaced by a lower-confidence candidate |
| 4 Search & filters | Search with suggestions (projects, developers, areas, RERA IDs). Filters: district/taluka, Navi Mumbai zone, status, type, completion years, min units, "located only", sort. URL-synced; shareable map viewport. Desktop 3-pane layout; mobile full map + filter sheet + results sheet |
| 5 Pages & compare | SEO project pages (sourced facts, completion-extension warning, registration table and change history, JSON-LD, breadcrumbs). Developer directory + developer pages. Area pages (district / taluka / ward). Compare up to 4 (per-browser tray, shareable link, differences highlighted, print/PDF). `sitemap.xml` (~10k URLs), `robots.txt`. Registry names title-cased for display; the registered name is kept |
| 6 Media | Upload images/PDF brochures (≤10 MB; type checked from file bytes; SVG/HTML rejected), official YouTube embeds (youtube-nocookie). Rights metadata is required; `unknown`/`link_only` media is never public. Local or S3/R2 storage |
| 7 Admin | Project editor: name/address/description edits with a mandatory source note → field provenance; configurations & prices with source; phase grouping (attach/detach RERA IDs); publish toggle. Users & roles; audit log; role-aware admin nav (agents see only their enquiries) |
| 8 Enrichment & infra | Wikidata (CC0) metro stations (82), railway stations (174 incl. high-speed rail stations under construction) and airports. Map layer toggles. "Nearby" straight-line distances on project pages (labelled *estimated*) |
| 9 CRM & accounts | Enquiry form (consent required, phone/email validation, honeypot, UTM capture, per-IP limit) → stored + emailed to `ENQUIRY_NOTIFY_TO` (vantiqueproperties@gmail.com). Admin pipeline (status, assignment, notes, tel/WhatsApp links). Saved projects and saved searches on the account page. WhatsApp floating button when `NEXT_PUBLIC_WHATSAPP_NUMBER` is set |
| 10 AI assistant | `/assistant` on Claude Opus 5.5 (`AI_MODEL`). Strict read-only tools over published data only; no enquiry or user data reaches the model. Cites project pages; refusal handling + server-side refusal fallback; prompt caching; per-user/IP hourly limits; conversations logged with token counts. Eval script `npm run ai:eval` (paid). **Off until `ANTHROPIC_API_KEY` is set** |
| 11 Hardening | CSP (+ HSTS in production), sandboxed `/uploads`, per-IP limits on login/enquiries/AI, `poweredBy` off, WCAG AA fixes (contrast token, link underlines, labels), axe checks on 6 pages, E2E against a **production build** |
| 12 Deployment | `npm run db:backup` (gzip + rotation; **restore verified**), PM2 config, production guide + pre-launch checklist ([DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md)), [docs/RUNBOOK.md](docs/RUNBOOK.md). Actual hosting needs your server/domain |

### Verification (2026-11-16)
- Unit + DB integration tests: **52/52**. They cover the importer, filters, formatting, media sniffing, enquiry validation, OSM matching, and the assistant tool layer (including a "no personal data in tool output" check).
- E2E against a production build: **26/26**, desktop and mobile. Covered:
  - explore, filters and search suggestions; project facts and JSON-LD;
  - the enquiry flow through to the admin pipeline;
  - compare; location approval, after which the project appears on the map;
  - price with a source, and media hidden without rights; saved projects;
  - the AI "not configured" state; security headers, sitemap and robots;
  - axe accessibility on 6 pages.
- Lint and typecheck clean; `npm audit --omit=dev`: 0 vulnerabilities.
- All public routes smoke-tested on the real data (22,674 registrations).

### Bugs found and fixed in phases 3–12
1. Nominatim's `jsonv2` responses use `category`, not `class`, so every boundary was rejected at first.
2. "Recommended" sort put overdue "ongoing" projects first. It now shows upcoming completions first.
3. Project facts repeated the full attribution sentence under every fact. Now a compact linked source per fact, with the full credit once at the bottom.
4. The mobile search bar covered the 2D/3D toggle.
5. A hydration error came from a button nested inside a button (mobile results bar + Save search).
6. Extension months were under-counted for month-end dates (Jun 30 → Feb 28 = 8 months, not 7).
7. React 19 cleared the enquiry form after a validation error; the typed values are now kept.
8. The enquiry email and location-review list showed ALL-CAPS registry names.
9. A single sourced price displayed as "₹1.85 Cr – ₹1.85 Cr".
10. Accessibility: low-contrast caption colour, colour-only links, and an unlabelled sort select.
11. The admin layout locked out agents. It now uses per-page role guards.
12. Historical Wikidata items (e.g. "RAF Santacruz") appeared as airports. Features with unknown status are now hidden.

### Known limitations / waiting on you
- **Pins:** 0 projects are on the public map until locations are approved. The OSM pilot depends on the public Overpass API, which was down most of the session; when it runs, candidates appear in Admin → Location review for your approval.
- **Taluka boundaries:** 9 of 25 (OSM has no admin_level-6 relation for the rest).
- **Email (SMTP):** not configured. Enquiries are stored and visible in admin, but no email is sent in production until SMTP is set.
- **AI assistant:** off until an Anthropic API key is set.
- **Prices, configurations and photos:** only what editors enter with a source (no portal scraping, per policy).
- **Hosting/domain:** not provisioned. The guide is ready.
- **Not built in Phase 8:**
  - Developer-website fact extraction: needs a vetted list of official sites, each checked against its robots.txt and terms.
  - Address geocoding: the registry file has no addresses.
  - Road/highway layers.
  - Prices and configurations can be entered by editors with a source in the meantime.

## Phase 2 — Data import (+ 3D map)

### Owner decisions (2026-11-16)
- Phase 1 approved. Gmail/SMTP is deferred: continue without it.
- Maps must be free/open source **and include 3D**.
- The owner suggested using the `morluto/rea` repo to understand ovation.ae. **Not used.**
  - It is a general MIT-licensed toolkit for AI agents to reverse-engineer apps and binaries. It contains nothing about ovation.
  - Using it to take apart ovation's proprietary app would break the Phase 0 rule against copying proprietary code.
  - The Phase 0 analysis already covers ovation's public functionality and UX.

### Delivered
- **Migrations:**
  - `003_geo_talukas.sql`: Mumbai City ward groups; talukas for Mumbai Suburban, Thane, Palghar and the Raigad MMR talukas; raw-string mappings (incl. `CTSO …`); Navi Mumbai membership and the pincode rule table (indicative).
  - `004_project_seed_rera.sql`: links each project to the registration it was created from.
- **Importer** (`src/lib/importer/`):
  - Pure parser/normaliser/QA (`maharera.ts`).
  - DB stage + publish (`run.ts`).
  - CLI `npm run import:maharera`.
  - Re-imports are diffs: changes go to `registration_status_history`; missing registrations are flagged, never deleted; the same file is detected.
- **Real data imported** into `vpapp_mmr` (AskRera snapshot 2026-11-14, CC BY 4.0):

  | Item | Count |
  |---|---|
  | RERA registrations | 22,674 |
  | Projects | 22,674 (one per registration until phases are grouped) |
  | Developer entities | 13,965 |
  | Pincodes | 265 (16 tagged Navi Mumbai) |
  | Registrations mapped to a taluka/ward | 22,009 |
  | Linked to district only (filing says just "Mumbai City" / "Mumbai") | 665 |
  | On the map | **0** (all locations pending; no invented coordinates) |

- **Admin** (`/admin`, editor+; upload and publish are admin only):
  - Dashboard.
  - Imports: upload → dry-run diff → publish.
  - Data quality: flag lists, plus possible phase groups for later manual grouping.
- **Explore page:** honest counts. 9,841 ongoing + extended, 0 on the map, all "location pending", with AskRera attribution.
- **3D map** (free): 2D/3D toggle.
  - 3D adds AWS Open Data terrain + hillshade, OSM building extrusions (OpenFreeMap tiles) and sky/fog.
  - Tilt and rotate controls.
  - The viewport is shareable via `#map=zoom/lat/lng/bearing/pitch`.
- Security headers (nosniff, frame, referrer, permissions policy). Server-action upload limit 25 MB.

### Verified
- **Dry run on the real file** matches the Phase 0 audit exactly:
  - 22,674 in scope; 0 invalid rows; 0 duplicate IDs.
  - Identical status split and QA flag counts (e.g. 166 overdue "ongoing", 132 missing promoter).
- Ongoing + extended counts per district match AskRera's own published table (Thane 3,091 · Mumbai Suburban 2,938 · Mumbai City 623 · Palghar 1,414).
- Re-importing the same file: 0 new, 0 changed, 22,674 unchanged; flagged as already published.
- `npm test`: 21 unit tests plus **3 DB integration tests** (with `TEST_DATABASE_URL`) on a disposable `_test` database. They cover:
  - dry run leaves live tables untouched;
  - no coordinates invented;
  - Navi Mumbai pincode tagging;
  - status-change history;
  - missing-from-snapshot flagging;
  - refusing to publish an import twice.
- `npm run e2e`: **11/11** (desktop + mobile) on a disposable DB. Covers:
  - 2D↔3D toggle and URL viewport;
  - non-admin gets 404 on `/admin`;
  - admin upload → dry run → publish → dashboard, data-quality and explore page reflect it;
  - duplicate-file detection.
- Lint and typecheck clean; production build passes; `npm audit --omit=dev`: 0 vulnerabilities.

### Bugs found and fixed
1. `csv-parse` 6 prototype-pollution advisory, relevant to admin uploads. Upgraded to v7 and added a regression test for `__proto__`/`constructor` headers.
2. The URL viewport was ignored after React's dev double-mount: removing a map strips the hash. Fixed by capturing and restoring the initial hash.
3. MapLibre warned when hillshade and terrain shared one source. Gave each its own source.
4. The E2E dev-server log inside the project tree caused an endless hot-reload loop on `/login`. Moved the log to the OS temp dir.
5. My first test fixture typed one row's dates from memory instead of copying them. Replaced it with the exact CSV line. Fixtures are now verbatim copies of real rows.
6. Flaky E2E (7 failures in one full run): Playwright starts the web server before `globalSetup`, so the test DB was dropped and recreated under a running server.
   - The reset now runs inside the webServer command (`scripts/e2e-reset-db.mjs`), before `next dev` starts.
   - E2E uses its own `vpapp_mmr_e2e_test` database.
   - Verified with integration tests followed by E2E back to back: 24/24 and 11/11.

### Known limitations
- No pins yet. The map shows OSM base data only until Phase 3 adds the OSM coordinate pilot and the admin pin tool.
- Phases of one project stay separate projects until an editor groups them (Phase 7). Candidates are listed in Data quality.
- The Navi Mumbai pincode rule is indicative and editable. 410206 also covers Panvel city.
- Email is not configured; login codes print to the dev console.

## Phase 1 — Foundation

### Changes from the Phase 0 design (owner decisions)
- Database: PostgreSQL/PostGIS/Supabase → **MySQL/MariaDB on XAMPP**, no Docker.
- Maps: Mapbox → **MapLibre GL + OpenFreeMap** (free, no API key).
- Auth: Supabase Auth → **custom email one-time code** (hashed codes and tokens, rate limits, httpOnly session cookie).
- Data sources: AskRera CSV confirmed as CC BY 4.0. Enrichment rules written in [docs/DATA_SOURCES_POLICY.md](docs/DATA_SOURCES_POLICY.md).

### Delivered
- `apps/web`: Next.js 16 + React 19 + Tailwind 4 with design tokens (white / light grey / navy).
- `db/migrations/001_core_schema.sql`: 35 tables (projects, RERA registrations, provenance, geography, developers, infrastructure, media rights, CRM, imports, AI logs, auth), plus a migration-tracking table created by the runner.
- `db/migrations/002_reference_data.sql`: sources, MMR region, 5 districts, Navi Mumbai market zone. **No project data.**
- `scripts/migrate.ts`: migration runner with checksums (`npm run db:migrate [-- --status]`).
- Explore page:
  - Desktop: filter panel, map and results panel.
  - Mobile: full-screen map.
  - Honest empty state ("No projects published yet").
- Email-code sign-in, account page, sign-out. Admin role is granted to emails listed in `ADMIN_EMAILS`.
- `GET /api/health`: database, migrations and integration configuration status.
- CI workflow: lint, typecheck, unit tests, migrate on MariaDB, build, E2E.

### Verified
- `npm run lint`, `npm run typecheck`: clean.
- `npm test`: 7/7 unit tests pass (INR formatting, dates, RERA ID formats including the new `PR/PM/PC/PP` IDs).
- `npm run build`: passes.
- `npm run e2e`: 6/6 pass on desktop Chrome and Pixel 7. Covers health check, map render with no worker errors, full sign-in with a wrong-code rejection, account page, sign-out, and the protected route redirect.
- `npm audit --omit=dev`: 0 vulnerabilities, after upgrading to Next 16, Nodemailer 10 and MapLibre 6.
- Login-code timestamps confirmed stored in UTC.

### Bugs found and fixed during the phase
1. Session time-zone mismatch: `CURRENT_TIMESTAMP` defaults used local time while queries compared against `UTC_TIMESTAMP()`. Fixed by forcing `time_zone = '+00:00'` on every pooled connection.
2. MapLibre 6 worker failed to load under the Next 16 bundler, leaving a blank grey map. Fixed by serving the worker from `public/vendor/maplibre/` via `setWorkerUrl`. An E2E regression check was added.
3. Critical and high advisories in Nodemailer 7, MapLibre 5 and Next 15's bundled PostCSS. Fixed by upgrading.

### Known limitations / pending owner input
- SMTP is not configured. Sign-in codes print to the dev console locally; production needs a Gmail App Password (or other SMTP) for vantiqueproperties@gmail.com.
- The GitHub remote is not yet set up, so CI will run once the repo is pushed.
- The mobile filter sheet and results bottom sheet arrive in Phase 4.

## Phase 0 log
- Reference site analysed for features and UX only.
- MahaRERA CSV profiled. The MMR subset has 22,674 registrations, about 9.8k of them ongoing or extended. Data-quality CSVs are in `docs/phase-0/data_quality/`.
- Source confirmed as AskRera, CC BY 4.0. The raw file was moved to `data/raw/` (git-ignored).

### 2026-12-17 — P51800053332 Sai Elegance research; MPE media memory fix
- **Sai Elegance (P51800053332, Kandivali W):** Housiey listing collected (1 BHK 420 sq ft from ₹1.21 Cr, 2 BHK 520–540 sq ft from ₹1.55 Cr; public price ₹1.21–2.58 Cr all-inclusive); address filled (indicative, cited). Research findings 95–98 added (pending review): completion extension 31 Mar 2026 → 30 Jan 2027; marketed as Rudra Developers / Urbex India while the MahaRERA promoter is Nirav Thaker Buildcon LLP; preliminary litigation screen (IBBI + web) found nothing; portal claim conflicts. Risk v1: 36.81 Moderate, coverage 0.33, HOLD. Not done (needs a person: CAPTCHA/login): MahaRERA complaints and documents, eCourts / Bombay HC / consumer search, MCA LLP master and charges.
- **mpe:media out-of-memory:** after the Common Crawl import the cache is 2.7 GB; the media step loaded every page body at once and crashed in drip cycles 2–4. Pages are now read one at a time (`cachedPages` generator); dry run over 6,794 pages: 862 matched, 4,131 files queued.
- **P51800053332 documents (owner capture, 17 Dec 2026):** `projects/P51800053332/` = MahaRERA page screenshot + 30 PDFs (4 exact duplicates). Transcription `data/projects-extract/json/45745.json` → dd:import → dd:consolidate/merge/risk run with `--rera=P51800053332` only (backup `vpapp_mmr-20261217-114232.sql.gz`); 94 changes, 0 conflicts. Risk v3: 18.25 Low, coverage 0.89, BUY WITH CAUTION (staff-only; capped until court search + MCA charges are recorded). Findings 99–104 pending review (suo-motu complaint SM12600213, AU SFB ₹23 Cr charge, CC excludes flats A-2001/2002 and B-2001 and validity to 10 Oct 2026, title chain, progress 9/21 slabs, AFS deviations); 97–98 rejected as superseded.
- **Note:** the 90 earlier owner screenshots are no longer in `VPapp/projects/`; dd:scan marked them `missing` (rows kept). Do not run dd:consolidate/merge for all registrations until they are restored — consolidation skips missing files.

### 2026-12-17 — Reference documents, Skylon findings, map check
- Migration 047 `project_reference_docs`: links original PDFs (source_files) to a registration with title, date, category, summary. Catalogue loaded from `data/reference-docs/2026-12-17_P51800053332_P51800034335.sql` (Sai Elegance 26, Skylon Suburbia 13; byte-duplicates skipped). Shown only to signed-in staff (agent+) as "Reference documents" inside the Legal & court records module; files open via the audited `/api/admin/dd/files/:id`. Public dossier carries none (verified). Owner decision of 2026-11-18 (no public Documents section) unchanged.
- Note: `npm run db:migrate` exited silently under low system memory; 047 was applied with the mysql client and recorded in schema_migrations with the file's sha256.
- Skylon Suburbia (P51800034335): research findings 105–110 (HC suits 279/286 of 2013, CC12600469 → appeal → non-compliance chain, title chain, SRA part OCC 20/08/2026, RERA unit-count inconsistency, encumbrance/bank). Risk now 21.23 Moderate, coverage 0.89, HOLD (pending high-severity findings).
- Maps: P51800034335 and P51800053332 already at the owner's coordinates. PM1181012500995 (West Center Meridian Court, Borivali) not applied: the given longitude 71.9163 is in the Arabian Sea ~90 km west of Borivali; awaiting corrected coordinates.
