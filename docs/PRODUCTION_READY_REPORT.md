# Production-Ready Pass: Delivery Report

Date: 2026-11-24. Covers the work planned in [PRODUCTION_READY_PLAN.md](PRODUCTION_READY_PLAN.md) (spec `prompt/update-whole-application.md` §3–§16 and `prompt/universal_application_security_anti_scraping_prompt.md`), built on 2026-11-23 by four workstreams (rbac, crm, seo_perf, security), then integrated, reviewed and fixed.

This report follows spec §17. Every result below says who ran it. "Integration" means the integration step on 2026-11-23, "fix step" means the step that fixed the code-review findings, and "docs step" means the documentation step that wrote this report on 2026-11-24. Nothing here is claimed as passing unless one of those steps ran it.

**Status: built and tested, awaiting owner review. Not deployed.** Open items are in §F.5 and in the acceptance checklist (§H). **Round 2 (2026-11-24)** is reported in §I: it extends the public lock to every surface, limits anti-scraping to signed-out visitors, turns auto-block on and adds the image importer. §I.6 gives the current status of the §E.4 and §F.5 items.

---

## A. Architecture

### A.1 Existing architecture (unchanged)

- Next.js 16 App Router, React 19, TypeScript and Tailwind 4 in `apps/web`. MySQL/MariaDB on XAMPP (no Docker), SQL migrations in `db/migrations` applied by `npm run db:migrate`.
- Custom auth: email one-time code and MPIN, hashed session cookie `vp_session`, roles `user < agent < editor < admin` (`src/lib/auth.ts`, `src/lib/authz.ts`). Every admin page calls `requireRole`, every server action calls `assertRole`.
- MapLibre GL with OpenFreeMap tiles; due-diligence dossier modules on `/projects/[slug]`.
- Enquiries (`enquiries`, `enquiry_events`) emailed to the sales inbox.

### A.2 Changes made

| Area | Change |
|---|---|
| Project page | One access policy module decides what each visitor gets. The page fetches, renders and serialises only public modules for non-staff |
| CRM | Extends `enquiries` (a lead is an enquiry) and `enquiry_events` (the timeline) instead of duplicating them. New buyer, pipeline and activity tables |
| Request path | A global Next 16 proxy (`src/proxy.ts`) runs a security gate on every non-static request, with no DB query on the hot path and fail-open behaviour |
| SEO | Structured data, metadata and FAQ for project pages are built from public facts only |
| Map | MapLibre is no longer in the project page's first-load bundle |

### A.3 New modules

| Module | Purpose |
|---|---|
| `src/lib/access.ts` | `canSeeFullDossier`, `homeForRole`, `safeNext`, `PUBLIC_DOSSIER_MODULES`, `PUBLIC_ACCESS_REGISTRY` (39 items), `getPublicAccess` resolver (60 s cache), `fieldVisible`, `setAccessRule` / `resetAccessRule` (audited) |
| `src/lib/audit.ts` | `writeAudit()` with phone/email/WhatsApp/mobile redaction |
| `src/lib/crm/*` | `pipeline`, `options`, `scope`, `buyers`, `leads`, `follow-ups`, `visits`, `negotiations`, `closing`, `metrics`, `notifications` |
| `src/lib/security/*` | `ip`, `limiter`, `blocklist`, `events`, `crawler`, `risk`, `enforce`, `gate`, `settings`, `request`, `admin` |
| `src/lib/seo/project-jsonld.ts` | `PublicProjectFacts`, `projectJsonLd`, `publicFaq`, `projectMetadata` |
| `src/proxy.ts` | Global gate, signed client-IP header, request id, no-store/noindex on private pages |
| Components | `dossier/locked.tsx`, `project/PublicFaq.tsx`, `admin/PublicAccess*.tsx`, `crm/{ActionForm, Badges, BuyerFields, KanbanBoard}.tsx` |
| Pages | `/admin/{leads, leads/[id], leads/board, leads/new, buyers, buyers/new, buyers/[id], follow-ups, site-visits, negotiations, closing, agents, reports, notifications, security, public-access}` |
| Routes | `/api/admin/crm/metrics`, `/api/admin/crm/leads`, `/llms.txt` |
| Scripts | `scripts/security-cleanup.ts` (`npm run security:cleanup`), `scripts/perf/vitals.mjs` (`npm run perf:vitals`) |
| Migrations | `032_crm.sql`, `033_security.sql`, `034_public_access.sql`, `035_crm_email_link.sql`; rollbacks in `db/rollback/` |

### A.4 Updated modules

`projects/[slug]/page.tsx` (lock, JSON-LD, FAQ, staff view), `lib/projects.ts` (`getProject` wrapped in `cache()`, optional `withNearby`), `lib/dd/queries.ts` (`getPublicProjectOverview`), `lib/enquiries.ts` (transactional `createEnquiry`, same signature; legacy `updateEnquiry` removed after review), `app/actions/engagement.ts` (staff refusal, error handling), login actions and page (`next` return-to, role home), `lib/rate-limit.ts` (same exports, delegates IP resolution, logs events), `lib/auth.ts` (`getCurrentUser` in `cache()`, security events), `lib/auth-mpin.ts`, `lib/authz.ts`, `lib/env.ts` (`TRUSTED_PROXY`, `HEALTH_TOKEN`), `next.config.ts` (headers), `api/health`, map/cards/boundaries/infra routes, DD file route, `MapView.tsx`, `ProjectMap.tsx`, `Explorer.tsx`, `ResultCard.tsx`, `Collapsible.tsx`, `CompareTray.tsx`, `SiteHeader.tsx`, `DossierNav.tsx`, `JsonLd.tsx`, `layout.tsx`, `robots.ts`, `sitemap.ts`, `AdminNav.tsx` (grouped; also the mobile-width fix), `Stat.tsx`, `/admin` dashboard, `/admin/enquiries` (now a redirect).

---

## B. Role-Based Access

### B.1 Public permissions (anonymous and signed-in `user`)

- `/projects/[slug]` shows what the public-access policy allows. Defaults (owner decisions 1–3): project header with taluka/district (no street address), 01 Overview (photos, videos, brochure PDFs), Key facts without address and coordinates, MahaRERA registration card with change history, and a public FAQ. Modules 02–16 are locked placeholders with a sign-in link that returns to the project. Locked values never reach the browser.
- The enquiry form is shown. Public JSON-LD has no `geo`, `streetAddress` or `postalCode`.
- Admins can change the policy globally (Admin → Public access) or per project. Four `fixed.*` items can never be made public.
- ~~**Not covered by the policy (owner decision 1):** `/compare`, `/api/projects/map`, `/api/projects/map/cards` and `lib/assistant.ts` still return address, coordinates and unit counts for published, located projects.~~ Round 2 (2026-11-24): the policy now covers every page and API with project data (§I.1).

### B.2 Sales Agent permissions (`agent`)

- Signs in to `/admin`, which shows the agent dashboard (8 cards, today's and overdue follow-ups, upcoming visits, open leads).
- Full project dossier on `/projects/[slug]`, no enquiry form and no mobile enquire bar; `submitEnquiry` refuses agents.
- CRM pages for **their own** leads and buyers only (scope enforced in the library inside a locked transaction; other leads are 404).
- No Agents, Reports, Users, Security or Public access (404). Nav shows CRM items plus Source files and Market data.

### B.3 Administrator permissions (`admin`; `editor` noted)

- Signs in to `/admin` with the CRM dashboard (12 cards linking to filtered lists, registry stats below).
- Full dossier, no enquiry form. All CRM records, assignment, Agents and Reports pages, project editing. Editors keep the same CRM access (owner decision 4).
- Admin only: reopening Won/Lost leads, archiving leads and buyers, users and roles, imports, Admin → Security, Admin → Public access.

### B.4 API security verification

| Check | Result | Run by |
|---|---|---|
| Anonymous HTML + RSC of `solitaire-b-p51700000197` and `dotom-desire-p51900017691` (live DB) and the seeded `e2e-lock-alpha-p51800096601`: zero hits for `/api/admin/dd/files`, `"lat":`, `GeoCoordinates`, `data-project-address`, `Overall risk band`, `Data coverage`, `DIN`, `CTS`, `survey`, `m-land"`, `maplibre`, `streetAddress`, `postalCode`, project lat to 5 dp; `MahaRERA`, RERA id, `Locked`, `id="enquire"` present | Pass | Integration (curl) |
| `rbac-project-lock.spec`: same leak check in e2e, locked placeholders, sign-in round trip, agent/editor/admin full view without enquiry form, buyer sees the public view | Pass (desktop + mobile) | Integration (full e2e, 170/0) |
| `public-access.spec` acceptance 1–6 (default lock, global unlock/relock, per-project lock, forced non-lockable row ignored, editor/agent 404, audit rows) | Pass | Integration; desktop re-run passed 6/6 in fix step |
| `/api/admin/crm/metrics` without a session | 404 | Integration (curl) and crm.spec |
| `?next=//evil.com` falls back to role home; `next=/projects/x` round-trips | Pass | rbac (curl), mpin.spec |
| `safeNext` open-redirect cases, registry defaults, precedence, cache, audit | 39 unit tests pass | rbac; included in the 1115-test suite run by the docs step |
| `submitEnquiry` refuses agent/editor/admin and inserts nothing | Unit tests pass | rbac; in the docs-step suite |

---

## C. CRM

### C.1 Database tables

Migration `032_crm.sql` (plus `035_crm_email_link.sql`), documented in [DATABASE_SCHEMA.md](../DATABASE_SCHEMA.md#sales-crm-032_crmsql-035_crm_email_linksql):
- New columns on `enquiries`: `buyer_id`, `stage`, `stage_changed_at`, `priority`, `lead_source`, `last_contact_at`, `next_follow_up_at`, `lost_reason`, `on_hold_until`, `created_by`, `deleted_at`, with six indexes.
- New tables: `buyers` (unique E.164 phone, soft delete), `buyer_projects`, `lead_stage_history`, `lead_contacts`, `lead_follow_ups`, `site_visits`, `lead_negotiations` (append-only), `lead_closings`, `lead_closing_documents` (status only), `notifications`.
- Backfill: stage from status, contact-form source, one history row per enquiry, buyers from existing non-spam enquiries.
- Live DB: 032–035 applied. The live DB has 0 enquiries, so the backfill was checked there only trivially. The real backfill was checked on scratch DBs and by `leads.integration`.

### C.2 Buyer management

`/admin/buyers` (list, search), `/admin/buyers/new`, `/admin/buyers/[id]` (edit, assignment, linked projects, leads, interaction history; archive is admin only). Dedupe by normalised phone (owner decision 7). Public enquiries link to an existing buyer but never change or un-archive it. Staff restores are audited (`crm.buyer.restore`).

### C.3 Lead management

`/admin/leads` with segments, search and filters (agent, project, source, priority, type, dates), sort and pagination. `/admin/leads/[id]` covers contact info, the Move-to-stage form with history, assign/priority/note, contact log, follow-ups, site visits, negotiation history, closing checklist, timeline, mark spam, and admin archive. `/admin/leads/new` for staff-entered leads. No auto-assignment (owner decision 6). `/admin/enquiries` redirects to `/admin/leads` and keeps its query string.

### C.4 Kanban functionality

`/admin/leads/board` (`components/crm/KanbanBoard.tsx`):
- Native HTML5 drag-and-drop plus a "Move to…" select on each card for keyboard and touch.
- `useOptimistic` moves that roll back when the server rejects them, with the reason in a live region.
- Won and Lost ask for confirmation (Lost takes an optional reason). Invalid drop targets are dimmed.
- Cards show name, phone, project, budget, source, agent, last interaction, next follow-up (overdue in red), priority and days in stage.
- Server rules (owner decision 5): forward skips allowed, back one stage, Lost/On hold (and Won) from any stage, only admins reopen Won/Lost. Each move checks `expectedFrom` under `SELECT … FOR UPDATE`, so a stale concurrent move is rejected.

### C.5 Follow-up management

Follow-ups are added and completed per lead. Completion notes go in a separate field, so the original note is never overwritten. `/admin/follow-ups` lists today's, overdue and upcoming items. In-app reminders `follow_up.due` / `follow_up.overdue` are generated lazily, at most every 5 minutes per user.

### C.6 Site visit management

Schedule, complete, cancel, mark no-show, add feedback. A reschedule creates a new row linked to the old one. `/admin/site-visits` lists them, and there is a `visit.upcoming` reminder.

### C.7 Negotiation and closing workflows

- **Negotiation:** append-only offer history (offered and expected price in whole rupees, status `discussing … withdrawn`); `/admin/negotiations`.
- **Closing:** one checklist per lead (verification, booking, agreement, payment, expected and actual dates) plus required documents with status only. Notes that look like PAN or Aadhaar numbers are refused. `/admin/closing` and a `closing.deadline` reminder.
- **Reporting:** `/admin/agents` (workload, editor+), `/admin/reports` (editor+), dashboard cards and `/api/admin/crm/metrics`.

---

## D. SEO

| Item | Delivered |
|---|---|
| Metadata | `projectMetadata()`: unique title, description, canonical, `og:url`, `og:image`, twitter `summary_large_image`, built from public facts only. Taluka/district are kept in title, description and breadcrumbs (owner decision 2) |
| Sitemap | Adds `/projects` and `/areas`; `lastModified` for areas, builders and developers (developer = latest of the developer and its projects) |
| Robots | `*` plus explicit mirrored groups for Googlebot, Bingbot, GPTBot, ClaudeBot, PerplexityBot, Google-Extended and CCBot (AI crawlers allowed, owner decision 12). Allow `/` and `/llms.txt`; disallow `/admin`, `/api/`, `/account`, `/login`. `/compare` is no longer disallowed, so crawlers can read its noindex |
| llms.txt | New `/llms.txt`: public surfaces and published districts only, a forbidden-word filter, `text/plain; charset=utf-8`, cached 1 h |
| JSON-LD | `serializeJsonLd()` now escapes `<`, `>`, `&`, U+2028 and U+2029 (the old escape did nothing). Root layout: Organization + WebSite with SearchAction. Project page: Residence, BreadcrumbList, FAQPage and WebPage. `geo`, street address and postcode appear only for staff or when an admin makes that field public |
| AEO / GEO / LLMO / SXO / VSO | A visible public FAQ (`PublicFaq`) that matches the FAQPage JSON-LD, uses question-style headings and answers from public facts. llms.txt and allowed AI crawlers support generative engines. Indexing headers: `noindex, nofollow` + `no-store` on private pages, `noindex` on `/api/*`, and nothing on robots, sitemap or llms.txt |

Verified: `seo.spec.ts` passed in the integration full run (robots, sitemap, llms.txt, home JSON-LD, project JSON-LD without geo/street and without `</`, FAQ, canonical and social tags, no map requests on the anonymous project page), and again in the fix step's partial run. 17 unit tests (`JsonLd.test.ts`, `project-jsonld.test.ts`) are in the docs-step suite. No external validator (such as the Google Rich Results Test) was run.

---

## E. Performance

### E.1 Identified root causes

1. **The project page shipped MapLibre to everyone.** `ProjectMap` imported `MapView` statically, so `/projects/[slug]` carried a 1116 kB chunk (306 kB gzip) in its first load, even for anonymous visitors, who now cannot see the map at all.
2. **Resize and zoom churn on the explore map** (from code reading in the plan): every container resize fired `moveend`, then a report, a pin refetch and `setData`; there was no DPR clamp, and `Collapsible` dispatched a synthetic window resize. In the headless lab the baseline already made **0** map refetches during the zoom sweep, so this could not be shown as a measured improvement.
3. Explorer re-rendered all cards on hover; `getProject` and `getCurrentUser` ran twice per request; `backdrop-blur` layers sat over the map.

### E.2 Fixes applied

- `ProjectMap` mounts `MapView` through `next/dynamic` (`ssr: false`) only when it comes within 400 px of the viewport. It is rendered only for staff.
- `MapView`:
  - `pixelRatio` is clamped to `min(DPR, 2)` and re-clamped when the resolution media query changes;
  - a resize-only `moveend` skips the report;
  - `setData` is skipped when the data signature is unchanged.
- Other fixes:
  - `memo` / `useCallback` / `useMemo` in Explorer, FilterPanel and ResultCard;
  - the synthetic resize in Collapsible was removed;
  - solid `bg-surface/95` replaces the blur on SiteHeader, CompareTray and DossierNav;
  - `cache()` on `getProject` and `getCurrentUser`;
  - directory and developer logos get explicit width and height, plus lazy and async decoding.
- `/api/projects/map` caps an unbounded full-card request at 1000 features. The main map uses slim pins with viewport bounds.

### E.3 Before/after measurements

Method: the same as the baseline. A production build (`next build`, Next.js 16.4.6, Turbopack, `.env.local`), served with `next start -p 3200`. Then `node scripts/perf/vitals.mjs http://localhost:3200 <out> --runs=3 --cpu=1`: headless Chromium with SwiftShader, 1280×800, a fresh context per run (cold cache), no network throttling, and the median of 3 runs. Lab numbers on the owner's PC, not field data.

- Before: `docs/perf/baseline.json` (2026-11-23 13:36 UTC) and `docs/perf/baseline-build.txt`.
- After: `docs/perf/after.json` (2026-11-23 18:56 UTC, i.e. 2026-11-24 IST) and `docs/perf/after-build.txt`.
- Diagnostic: `docs/perf/after-coop-disabled-lab.json` is the same build and the same script, but Chromium was launched with `--disable-features=CrossOriginOpenerPolicy` (a scratch copy of the script; the committed script is unchanged). It is explained below.
- Deviation: the after build used dist dir `.next/perf-after` instead of `.next-perf`, because `.next-perf` was being served by another `next start` on :3101 and rebuilding it would have broken that server. Only the :3200 process was stopped afterwards; :3000 was not touched.

**First Load JS (uncompressed / gzip, kB = 1024 bytes, same method as the baseline)**

| Route | Before | After | Change |
|---|---|---|---|
| `/projects/[slug]` | 1787.2 / 505.2 | **674.9 / 200.1** | **−1112.3 / −305.1 (−62% / −60%)** |
| `/` | 692.5 / 204.9 | 692.8 / 205.0 | ≈ 0 |
| `/projects`, `/builders`, `/areas` | 637.8 / 188.4 | 637.8 / 188.4 | 0 |
| `/admin` | 699.8 / 205.6 | 742.3 / 216.4 | +42.5 / +10.8 (CRM dashboard and grouped nav) |
| `/admin/projects/[id]` | 1906.0 / 537.7 | 1964.3 / 552.3 | +58.3 / +14.6 (still includes MapLibre for the pin editor) |
| `/admin/locations` | 1883.0 / 530.5 | 1926.6 / 543.1 | +43.6 / +12.6 (still includes MapLibre) |

The project page's first-load drop (−1112 kB) matches the size of the MapLibre chunk (1116 kB), as the plan targeted.

**Runtime medians.** `JS` is encoded bytes downloaded; `map` = `/api/projects/map` requests on load.

| Page | Run | TTFB | FCP | LCP | CLS | Long tasks (ms) | TBT | JS bytes | Req | MapLibre loaded |
|---|---|---|---|---|---|---|---|---|---|---|
| `/` | Before | 180 | 336 | 712 | 0.036 | 6 (423) | 123 | 539,186 | 75 | yes |
| | After | 207 | 6,212 | 6,924 | 0.036 | 15 (1,644) | 894 | 541,213 | 75 | yes |
| | After, COOP off | 188 | 380 | 1,008 | 0.036 | 13 (1,474) | 745 | 541,213 | 75 | yes |
| `/projects` | Before | 203 | 364 | 364 | 0 | 2 (133) | 33 | 203,478 | 48 | no |
| | After | 227 | 6,412 | 6,412 | 0.0002 | 1 (103) | 53 | 204,563 | 48 | no |
| | After, COOP off | 238 | 456 | 456 | 0 | 2 (113) | 15 | 204,563 | 48 | no |
| `/projects/solitaire-b-p51700000197` | Before | 109 | 316 | 316 | 0 | 1 (91) | 33 | **530,467** | 39 | **yes** |
| | After | 82 | 6,236 | 6,236 | 0 | 1 (89) | 39 | **219,090** | 39 | **no** |
| | After, COOP off | 68 | 256 | 256 | 0 | 1 (106) | 56 | 219,090 | 39 | no |
| `/builders` | Before | 69 | 232 | 232 | 0 | 0 (0) | 0 | 203,478 | 66 | no |
| | After | 93 | 6,176 | 6,176 | 0.0001 | 1 (103) | 53 | 204,563 | 66 | no |
| | After, COOP off | 99 | 252 | 252 | 0 | 1 (70) | 20 | 204,563 | 66 | no |
| `/areas` | Before | 173 | 304 | 304 | 0 | 1 (50) | 0 | 203,478 | 51 | no |
| | After | 197 | 6,128 | 6,128 | 0 | 1 (51) | 1 | 204,563 | 51 | no |
| | After, COOP off | 197 | 340 | 340 | 0 | 1 (50) | 0 | 204,563 | 51 | no |

**Zoom sweep on `/`** (DPR 1 → 1.25 → 1.5 → 2 → 1.5 → 1, then resizes to 1100×800, 1440×900 and 1280×800; 3 runs):

| Run | Map requests during sweep | Sweep long tasks | Sweep CLS |
|---|---|---|---|
| Before | 0, 0, 0 | 1 / 0 / 1 tasks, 50 / 0 / 65 ms | 0 |
| After | 0, 0, 0 | 26 / 26 / 28 tasks, 2,469 / 2,549 / 2,643 ms | 0 |
| After, COOP off | 0, 0, 0 | 23 / 28 / 25 tasks, 2,207 / 2,619 / 2,359 ms | 0 |

**Reading the numbers honestly:**

- **Improved, as targeted:** the anonymous project page no longer downloads MapLibre. It downloads 219 kB of JS instead of 530 kB (−59%), and its first-load JS fell by 1112 kB. With the COOP effect removed, its FCP/LCP is 256 ms against 316 ms before. The zoom sweep still makes zero map refetches.
- **COOP lab artefact (needs a real-browser check).** In the "After" run every page's FCP and LCP is about 6.2 s, while TTFB stayed at 70–240 ms and `curl` fetches the full HTML in 30–270 ms. The docs step isolated the cause: the new `Cross-Origin-Opener-Policy: same-origin` header (contract C11) makes Chromium move the first navigation of a fresh context into a new renderer process, and in this headless setup that took about 5.9 s. Evidence:
  - The stall also happens on `/robots.txt`, which bypasses the proxy and has no subresources.
  - It disappears when the header is stripped through request interception (5.97 s → 0.03–0.11 s).
  - It disappears with `--disable-features=CrossOriginOpenerPolicy` or `--renderer-process-limit=1`.
  - A second navigation in the same context is fast.

  The process spawn cost is specific to this machine's headless setup and is normally far smaller in a desktop browser, but that has **not been verified**. Until it is, the "After" FCP/LCP figures must not be read as a site-wide regression or as a pass. The "COOP off" row is a diagnostic, not a production configuration.
- **Regression not yet explained: main-thread work on `/`.** Long-task time on load rose from 423 ms to about 1.5 s (TBT 123 → 745–894 ms). During the zoom sweep it rose from 0–65 ms to about 2.2–2.6 s, with or without COOP, while map requests stayed at zero. One plausible cause is the new MapView pixel-ratio re-clamp: it redraws the map at each DPR step, and the lab draws with software WebGL (SwiftShader). This has **not been confirmed**, and the load-time increase on `/` is not explained by it. It needs profiling before release.
- Home CLS is unchanged (0.036; one run per side shows 0.318 from the same early layout shift). LCP on `/` with COOP off (1.0 s) is within the spec's 2.5 s target but slower than before (0.7 s).
- INP, API response times, component render counts and memory were **not measured**: the probe does not collect them.

### E.4 Remaining bottlenecks

1. Main-thread long tasks on `/`, on load and during DPR changes (above). Profile `MapView` with the DPR re-clamp disabled to confirm or rule it out.
2. COOP renderer-swap cost: measure in a normal desktop Chrome and on a phone. If it is real, consider `same-origin-allow-popups` or dropping COOP on public HTML (a security trade-off for the owner).
3. `/admin/projects/[id]` and `/admin/locations` still include MapLibre in their first load (staff only). They could lazy-load the pin editor map the same way.
4. Gallery images have no responsive `sizes`/`srcset`: media rows hold a single URL with no variants.
5. `/` still downloads MapLibre on load, by design (the explore map is the home page).

---

## F. Quality Assurance

### F.1 Test cases added or updated

- **Unit:** `access.test.ts` (39), `engagement.test.ts` (staff refusal, error path), `crm/pipeline.test.ts`, `audit.test.ts`, `enquiries.test.ts`, `seo/project-jsonld.test.ts` and `content/JsonLd.test.ts` (17), `security/{ip, limiter, crawler, risk, blocklist, events, gate, admin}.test.ts`.
- **Opt-in DB integration:** `crm/leads.integration.test.ts` (10 after fixes: buyer create/link, agent isolation, stale-move rejection with concurrency, transition rules, notification dedupe, legacy status sync, page reads and writes, mark spam, concurrent phone, archived buyer, email link) and `security.integration.test.ts` (5).
- **E2E:**
  - New: `rbac-project-lock`, `public-access`, `crm`, `seo` and `security` specs.
  - Updated: `vantique-maps`, `dossier-admin`, `admin-record-editor`, `mpin`, `phase3-10-flows`, `qa-admin-regressions`, `content-pages`, `phase1`, `helpers`.

### F.2 Test execution results

| Run | Result | When / who |
|---|---|---|
| `npx tsc --noEmit` | exit 0 | Docs step, 2026-11-24 (also integration and fix step) |
| `npm test` (full Vitest) | 91 files passed, 20 skipped; **1115 passed**, 107 skipped (opt-in), 0 failed | Docs step, 2026-11-24 |
| `npx eslint src scripts e2e` | exit 0 | Integration (the fix step linted only the changed files) |
| `crm/leads.integration` + `security.integration` on scratch `_test` DBs | 10/10 and 5/5 (the fix step; 035 applied cleanly in the full migration chain) | Fix step |
| `npm run db:migrate` twice on live `vpapp_mmr` after backup | "No pending migrations" both times (032–034); 035 later applied by the fix step | Integration, fix step |
| Full Playwright suite, production build, fresh e2e DB, desktop + mobile | **170 passed, 17 skipped, 0 failed** (40.5 min) | Integration, **before** the review fixes |
| Playwright security, seo, content-pages, crm (desktop + mobile) | 63 passed, 11 skipped, 0 failed | Fix step, after fixes |
| Playwright phase3-10-flows, public-access, rbac-project-lock | Stopped at the 590 s timeout after 58/115 tests: public-access 6/6 and rbac-project-lock 6/6 passed on desktop; **1 failure**, `explore: filters drive URL + list` (Aditya Heights card not visible after `district=thane`); mobile not reached | Fix step, after fixes |
| Perf probe (before/after) | See §E | seo_perf (baseline), docs step (after) |

### F.3 Regression results

- The integration run's first full e2e pass had 13 failures. All were fixed: one real bug (AdminNav `sr-only` spans made every mobile admin page 1513 px wide instead of 412 px; buttons on `/admin/security` and `/admin/public-access` could not be clicked on phones) and spec issues (double sign-in, a transition the owner rules forbid, a changed selector, duplicate `header` locators, the JSON-LD block order, lazy-map scrolling, a RERA id collision with another spec, a fixture left published, port-specific URL regexes).
- The anonymous `/api/health` response changed (owner decision 13); `e2e/phase1.spec.ts` was updated to match.
- **Open:** the post-fix `explore: filters drive URL + list` failure. It was not checked against the pre-fix code, so it is unknown whether the fixes caused it.

### F.4 Security findings (code review) and their status

| Finding | Severity | Status |
|---|---|---|
| `findOrCreateBuyer` race: two first enquiries for the same new phone could deadlock and lose the enquiry | medium | Fixed: plain read and insert, re-read on ER_DUP_ENTRY, whole-transaction retry on deadlock; integration-tested |
| `submitEnquiry` had no try/catch around the new transactional `createEnquiry` | medium | Fixed: form error, typed values kept; unit test |
| A public enquiry could write an attacker's email onto a real buyer and un-archive them | medium | Fixed: public enquiries never change existing buyers; staff restores audited |
| A `vp_session` cookie (unvalidated) switched off page rate limiting | medium | Fixed: a finite 5x page budget (contract C6 amended). Superseded in round 2: the proxy now validates the cookie against `sessions` and exempts validated sessions only (docs/SECURITY.md gap 14, resolved) |
| Silent un-archive with no audit | low | Fixed (as above) |
| 032 email backfill left some email-only enquiries unlinked | low | Fixed by new migration 035 (032 untouched, so its checksum still matches) |
| Legacy `updateEnquiry` bypassed the transition rules | low | Fixed: removed together with the orphaned `EnquiryUpdateForm.tsx` |
| X-Forwarded-For bypass with `TRUSTED_PROXY` unset (the shipped default) | low | Mitigated: production warning, blocking pre-launch item; the code default is unchanged (owner decision 9) |
| A section lock did not drop address/geo from the JSON-LD | low | Fixed for geo/address; type/completion governed by their field keys (documented in the registry hint) |

### F.5 Outstanding issues

1. ~~Re-run the **full** e2e suite on the post-fix code (desktop + mobile) and resolve `explore: filters drive URL + list`.~~ Resolved in round 2 (§I.6).
2. Profile the `/` long-task regression and check the COOP navigation cost in a real browser (§E.4). Round 2: partly resolved (§I.5, §I.6).
3. ~~The public-access policy does not cover `/compare`, the map/card APIs or `lib/assistant.ts`.~~ Resolved in round 2 (see section I).
4. ~~The auto-block acceptance check cannot pass while log-only.~~ Round 2: auto-block is on; see section I for the lifecycle check.
5. The YouTube embed under COOP/CORP has not been checked in a browser test.
6. No staff-session smoke test was done against the owner's dev server; staff views are covered on the e2e DB only.
7. ~~Stale servers on :3100-:3102 and scratch `_test` databases.~~ Cleaned up on 2026-11-24.
8. (Resolved 2026-11-24: both files hold only `.next/types` paths.) Build side-effects: `next-env.d.ts` imported `.next/crmfix/types` (left by the fix step's build), and `tsconfig.json` lists `.next-perf` and `.next/crmfix` type paths added by earlier builds. The docs step restored both files after its own build. The next normal `next build` rewrites `next-env.d.ts`.
9. Email-only buyers can still be duplicated when two first enquiries from the same new email arrive at once (no unique email index). Both enquiries are saved.

---

## G. Deployment

Full steps are in [DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md) ("Upgrading an existing install to the 2026-11-23 release").

### G.1 Migration instructions

```bash
cd apps/web
npm run db:backup
npm run db:migrate          # 032_crm, 033_security, 034_public_access, 035_crm_email_link; round 2: 036_security_blocks, 037_media_sources
npm run db:migrate          # must report no pending migrations
```

All of them are additive and re-runnable, and none deletes data. The app fails open if a table is missing (locked defaults, no blocks, a CRM notice on the dashboard). Apply the migrations before staff use the CRM.

### G.2 Configuration changes

| Variable / setting | Default | Notes |
|---|---|---|
| `TRUSTED_PROXY` | unset (no proxy assumed; last X-Forwarded-For entry used) | IPs/CIDRs and presets `loopback`, `private`, `cloudflare`, `vercel` (round 2). Usually `loopback` or `loopback,cloudflare`, **only** behind a reverse proxy that overwrites X-Forwarded-For, with port 3000 firewalled. Blocking pre-launch item |
| `HEALTH_TOKEN` | unset | 24+ characters; `Authorization: Bearer …` unlocks the detailed `/api/health` |
| `security_settings.auto_block_enabled` | `1` with `auto_block_minutes` `30` (migration 036, round 2) | Owner decision 2026-11-24: 30-minute blocks for signed-out visitors, repeat offences blocked again |
| `security_settings.events_retention_days` | `90` | Used by `npm run security:cleanup` |
| Headers | COOP same-origin, CORP same-site, HSTS without preload | In `next.config.ts` |
| npm scripts | `security:cleanup`, `perf:vitals` | Already in `apps/web/package.json` |

### G.3 Deployment procedure

1. Back up, then migrate (G.1).
2. Set the environment (G.2) and rebuild: `npm ci && npm run build`.
3. Restart under PM2.
4. Smoke checks:
   - anonymous `/api/health` is `{"status":"ok"}`;
   - an anonymous project page shows `Locked` placeholders and no street address;
   - `curl -I /admin` shows `noindex, nofollow` and `no-store`;
   - robots, sitemap and llms.txt use the production domain;
   - Admin → Security and Admin → Public access open for an admin.
5. Schedule a weekly `npm run security:cleanup -- --apply` and daily backups. Set `BACKUP_KEEP` so backups are not rotated away after 14.

### G.4 Rollback procedure

Take a backup, rehearse on a scratch copy, then run the files in reverse order: `db/rollback/037_media_sources_down.sql` (keeps stored media), `036_security_blocks_down.sql` (drops the incident history and sets auto-block back to off), `034_public_access_down.sql`, `033_security_down.sql`, `032_crm_down.sql`. Each drops only its own objects and keeps `audit_log`. **032's rollback drops all CRM data.** 035 has no rollback file (undo from the pre-035 backup if needed). Deploy the previous app build together with a 032 rollback.

---

## H. Acceptance checklist (spec §15)

Legend:
- **Verified:** a test or check that someone ran covers the item. The evidence column says what.
- **Partly verified:** only part of the item is covered.
- **Not verified:** not covered by any run.
- **Not met:** the item is knowingly not satisfied.

### Public Visitor

| Item | Status | Evidence |
|---|---|---|
| Header visible | Verified | Leak check (MahaRERA, RERA id present); rbac-project-lock e2e |
| Overview visible | Verified | dossier-admin e2e (anonymous: 1 module + 15 locked) |
| Key facts visible without location | Verified | Leak check (no lat, GeoCoordinates, streetAddress, postalCode, data-project-address); rbac-project-lock e2e |
| MahaRERA registration visible | Verified | `#regs-section` in dossier-admin and rbac-project-lock e2e |
| All other sections locked | Verified | dossier-admin e2e; `Locked` ×63 in anonymous HTML |
| Sidebar matches the locked sections | Verified | DossierNav locked state checked by rbac-project-lock / dossier-admin e2e (full run, pre-fix) |
| Restricted content is not rendered | Verified | Anonymous HTML leak check on 3 projects |
| Restricted data is not returned by public APIs | Round 1: **Not met** (by owner decision 1). **Round 2: Verified** under the default policy | Round-2 integration fetch checks on every list/map/search/compare surface (HTML, RSC, JSON) and `public-access-surfaces.spec`; map pins stay public by owner decision (`lists.mapPins`). See §I.4 and §I.7 |
| Restricted information is not exposed in page source or frontend state | Verified for `/projects/[slug]` | HTML + RSC leak check; JSON-LD without geo/street |

### Sales Agent

| Item | Status | Evidence |
|---|---|---|
| Login works | Verified | mpin.spec "an MPIN agent lands on /admin" |
| Complete project information visible | Verified | rbac-project-lock "agent: every module with its data" |
| All authorized sidebar sections unlocked | Verified | Same spec |
| CRM accessible | Verified | crm.spec |
| Assigned leads accessible | Verified | crm.spec agent scoping; leads.integration (cannot read or move another agent's lead) |
| Sales Agent dashboard available | Verified | crm.spec and qa-admin-regressions: an agent lands on `/admin` and sees the `My assigned leads` card |
| Admin-only functions inaccessible | Verified | crm.spec (404s, no Agents/Reports/Users nav); public-access.spec and security.spec (404) |
| Enquire About This Project section removed | Verified | rbac-project-lock (no `#enquire`, no mobile bar); engagement unit tests |

### Administrator

| Item | Status | Evidence |
|---|---|---|
| Admin login redirects to Admin Dashboard | Verified | mpin.spec "email + MPIN -> /admin"; `homeForRole` unit tests |
| Full project access | Verified | rbac-project-lock "admin: every module" |
| All project information editable | Verified (existing editor) | admin-record-editor e2e in the integration full run; no new editor features in this pass |
| Buyer management available | Partly verified | leads.integration (create, link, archived-buyer handling); `/admin/buyers` pages not exercised in e2e |
| Lead management available | Verified | crm.spec; phase3-10-flows (lead page stage move and note) |
| Kanban board functional | Verified | crm.spec (drag persists, select persists, Won confirmation, rejected move restores the card) |
| Follow-up notes and history saved | Partly verified | leads.integration covers the page reads and writes; `/admin/follow-ups` renders in the qa-admin-regressions route check; the follow-up form is not exercised in e2e |
| Site visits manageable | Partly verified | Library-level integration test; `/admin/site-visits` renders in the qa-admin-regressions route check; forms not exercised in e2e |
| Negotiations manageable | Partly verified | Library-level integration test; `/admin/negotiations` renders in the route check; forms not exercised in e2e |
| Documentation and closing manageable | Partly verified | Library-level integration test; `/admin/closing` renders in the route check; ID-number guard unit-tested; forms not exercised in e2e |
| Sales Agent management available | Partly verified | `/admin/agents` (workload) renders in the qa-admin-regressions route check; agents are created and assigned roles through the existing Users page |
| Reports available | Partly verified | `/admin/reports` renders in the qa-admin-regressions route check; figures not checked |
| Enquire About This Project section removed | Verified | rbac-project-lock (admin) |

### SEO and Search Visibility

| Item | Status | Evidence |
|---|---|---|
| Unique page metadata | Verified for project pages | seo.spec (title, canonical, og, twitter); other page types not re-checked |
| Canonical URLs | Verified | seo.spec |
| sitemap.xml | Verified | seo.spec; curl (contains `/projects`, `/areas`) |
| robots.txt | Verified | seo.spec; curl (all groups, disallows, no X-Robots-Tag) |
| llms.txt | Verified | seo.spec; curl (200 text/plain, cache 1 h, no forbidden words) |
| JSON-LD structured data | Verified | seo.spec; JSON.parse of home JSON-LD; unit tests |
| Public-only indexable content | Verified | robots disallows; noindex headers on `/admin`, `/account`, `/login`, `/api` (curl, security.spec) |
| Private dashboard routes protected | Verified | `/admin` 307 to `/login` with noindex/no-store; role 404s in e2e |
| No misleading or fabricated structured data | Verified by tests and code review | JSON-LD built only from public DB facts (unit tests); no external rich-results validator run |

### Performance

| Item | Status | Evidence |
|---|---|---|
| Root cause of slow loading identified | Verified | MapLibre in the project page's first load (1116 kB), §E.1 |
| Zoom-related rendering issue investigated | Verified (investigated) | Zoom sweep: 0 refetches before and after. **But** sweep long tasks rose from ≤65 ms to about 2.5 s; still open |
| Unnecessary rendering reduced | Not verified | Memoisation implemented; render counts not measured |
| Duplicate API requests eliminated where applicable | Partly verified | 0 map refetches during the sweep (before and after); `cache()` dedupe of getProject/getCurrentUser not measured |
| Lazy loading implemented where appropriate | Verified | after.json: no MapLibre on the project page; seo.spec: no map requests on the anonymous project page |
| Images optimized | Partly verified | Logos get width/height and lazy decoding (code); gallery responsive sizes not done |
| Large datasets handled efficiently | Partly verified | Slim viewport pins, 1000-feature cap, card-id budget (security.spec 429); no load test |
| Before/after performance measurements documented | Verified | §E.3; `docs/perf/` |

---

## I. Round 2 (2026-11-24)

Round 2 was built on 2026-11-24 by four workstreams (public lock, security, perf, image sources), then integrated, reviewed and fixed. "Integration" below means the round-2 integration step, "review fix step" means the step that fixed the round-2 code-review findings, and "docs step" means the documentation step that wrote this section. A result is listed only if one of those steps ran it.

**Status: built and tested, awaiting owner review. Not deployed.** Migrations 036 and 037 are applied to `vpapp_mmr`.

### I.1 What changed, per owner decision

**Decision 1: the public lock applies on every page and API that shows project data.** The same admin-configurable registry (`PUBLIC_ACCESS_REGISTRY`, same keys and defaults) is used everywhere; there is no second policy.
- **Surfaces enforced on the server:**
  - JSON: `GET /api/projects`, `/api/projects/map` (slim and full), `/api/projects/map/cards`, `/api/projects/facets`, `/api/search/suggest`;
  - pages: the home page's server data (Explorer), `/projects`, `/areas/[...path]`, `/developers` and `/developers/[slug]` (promoter and brand views), `/builders/[slug]`, `/compare`, `/account` (saved projects);
  - the assistant library: `lib/assistant.ts` (`search_projects`, `get_project`, `area_stats`, `find_developer`).
- **Audited, no change needed:** `/areas`, `/builders` (names and counts only), `sitemap.ts` and `llms.txt` (slugs and names only), `/api/infra` and `/api/geo/boundaries` (no project data), and the admin routes, CSV export and `/api/admin/*` (already staff-only).
- **Field mapping** (documented once in `src/lib/access.ts`, "list surfaces"):
  - always public, as the fixed header: name, slug, status, developer, MahaRERA IDs, taluka/district, location status;
  - type → `facts.type`; completion → `facts.completion`; units → `facts.units`; price → `facts.price`;
  - street address and PIN code → `header.address`; location accuracy → `facts.location`;
  - pins and card coordinates → new `lists.mapPins`; card photo → `overview.media`; configurations → `m-units`; registration dates → `registration.dates`; nearby infrastructure → `m-location`;
  - on developer pages: company registry and directors → `m-promoter`; court and insolvency records → `m-legal` + `m-insolvency`.
- **New registry keys:** `lists` (a section, fixed public) and `lists.mapPins` (lockable, sensitive, public by default, so the site-wide pins stay public as the owner decided earlier). Both appear automatically on Admin → Public access and in the per-project panel. No migration was needed.
- **Anti-bulk limits for public visitors** (anonymous and role `user`; staff are never capped):
  - **Page depth:** at most 50 pages (`PUBLIC_MAX_PAGE` = `PUBLIC_API_MAX_PAGE`) on `/api/projects`, `/projects`, `/areas/...`, `/developers/...` and `/builders/...`. Deeper API pages return `items: []` with `X-Result-Capped: 1`; deeper HTML pages show a notice and no cards (`lib/public-list.ts`, `ListLimitNotice`).
  - **Map:** full popup cards are capped at 100 per request whatever `bbox`/`view` is sent (staff 1000). Public slim-pin requests must send `view` and get at most 1000 pins (`PUBLIC_MAP_SLIM_CAP`).
  - **Daily card budget** (`lib/security/card-budget.ts`): 3000 cards per day per address for anonymous visitors (IPv6 per /64), 6000 per day per account for role `user`. A full map card counts a quarter. Over budget: "come back later" notice, `X-Result-Capped: budget` on JSON, and a `bot.card_budget` (anonymous) or `bot.card_budget_user` (high, one email per account per day to `ADMIN_EMAILS`) event.
- **Filters that would reveal locked values are dropped** (`publicFilters`):
  - with `header.address` locked (the default): the `locality` (PIN code) and `village` filters, the Locality and Village facet options, and address/PIN matching in text search;
  - with `facts.type` locked: the `type` filter;
  - with `facts.units`, `facts.completion` or `registration.dates` locked globally: `minUnits`, `from`/`to` and the matching sorts;
  - a per-project override that locks units, completion, type, registration date, pin or address excludes that project from the matching filter, and the sort treats its value as unknown (`lockedIds`, `lockedOrder`).
- **Visible changes under the default policy:**
  - explore cards and search suggestions show taluka/district instead of the street address;
  - the map popup no longer says "Location approximate" to the public;
  - `/developers/[slug]` hides the company registry, directors and court/insolvency records from the public;
  - unit totals show "Locked" when `facts.units` is locked globally;
  - `/compare` shows "Locked — sign in" in locked rows and never computes those values;
  - the assistant returns "Locked" and is told not to guess.
  - An admin can restore the address and approximate-location text by unlocking `header.address` / `facts.location` on Admin → Public access.

**Decision 2: anti-scraping applies to signed-out visitors only.**
- The proxy validates the `vp_session` cookie against `sessions` (`lib/security/session.ts`: live row, active user, 60 s cache, single query per token, 30 cache misses per minute per address, at most 50 checks at once, 750 ms timeout; any doubt counts as signed out). The round-1 5x session page budget is removed.
- Signed-in visitors (any role, including `user`) skip the gate's page, API and form limits, crawler checks, risk scoring and automatic blocks. Manual blocks and route-level limits (sign-in, OTP, MPIN, card ids) still apply. Role `user` keeps its per-account card budget (above).
- The proxy passes a signed `x-vp-session` marker downstream, so a route handler never auto-blocks a signed-in request.
- Signing out, revoking other sessions and deactivating a user end the exemption at once in that process (other processes: up to 60 s).
- **`TRUSTED_PROXY`:** a comma/space-separated list of IPs, CIDRs and presets `loopback`, `private`, `cloudflare`, `vercel` (automatic when `VERCEL=1`). X-Forwarded-For is read right-most-untrusted. With `cloudflare`, `CF-Connecting-IP` is trusted only through a Cloudflare hop. Production logs a warning at startup when it is unset or invalid, and Admin → Security shows it. Per-hosting values are in [DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md) and [SECURITY.md](SECURITY.md) "Round 2".
- **Every counter and block is keyed by `ipKey()`**: the address for IPv4, the /64 for IPv6.

**Decision 3: auto-block is on, for 30 minutes, again on a repeat.**
- Migration 036: `security_block_incidents`, `auto_block_minutes = 30`, `auto_block_loopback = 0`, and `auto_block_enabled = 1` (only where the setting was still the untouched 033 default).
- At the risk threshold (80) a signed-out address gets a 30-minute `ip_blocks` row plus an incident (IP, network, user agents with counts, UA fingerprint, paths with counts, request count and window, rule, reasons, score, first/last seen, block start and expiry, repeat number, country from a trusted edge header only, how the IP was resolved). Access returns by itself on expiry; doing it again gives block #2, #3, … each for 30 minutes. An auto-blocked address can still open `/login`.
- **Never auto-blocked:** validated sessions, verified Googlebot/Bingbot (also an address DNS-verified as one in the last 24 h), allowlisted, unknown and loopback addresses.
- **Safeguards added by the review fix step:**
  - in production with `TRUSTED_PROXY` unset, auto-blocking is refused and only "would block" is logged (Admin → Security: "Auto-blocking: disabled until TRUSTED_PROXY is set");
  - an address showing 6 or more User-Agent families is treated as shared (carrier-grade NAT): rate-limited, recorded, not blocked;
  - at most 8 active auto-blocks per /24 (IPv6 /48), after which one 30-minute network block is written; at most 30 new auto-blocks per process per minute;
  - manual and automatic rules load separately (5000 each), so automatic blocks can never push out a manual block.
- **Admin → Security → Blocked visitors** groups incidents per offender (status with minutes left, total blocks, repeat-offender and shared-address markers, last offence, rules, max score, request totals, peers on the same /24 or UA fingerprint), with "By network (/24)" and "By user agent" views and a full incident history. Actions: Unblock now, Block permanently, Mark as allowed (reason and confirmation required; audited; nothing deleted).

**Decision 4: cleanup.** The lead stopped the stale servers on :3100–:3102, dropped the scratch databases and restored `next-env.d.ts` and `tsconfig.json`. The docs step confirmed that both files now hold the clean content (`.next/types` only).

**Owner note: project images from trusted sources.**
- Sources researched, ranked and measured in [IMAGE_SOURCES.md](IMAGE_SOURCES.md) (robots.txt checked live on 2026-11-24).
- Importer `scripts/images/import.ts` (dry run by default; `--apply`, `--limit`, `--project`, `--source`, `--max-per-project`, `--json`). Sources: developer sites (approved pages only), YouTube thumbnails from those pages, images inside stored brochure PDFs, Wikimedia Commons via Wikidata P18 / OSM image tags (CC0, PD, CC BY, CC BY-SA only). Openverse and Mapillary are skipped because their robots.txt disallows the APIs; MahaRERA photos stay a manual route.
- Developer-site images on the approved site's own host are published with the owner's 2026-11-17 attestation; images from other hosts, YouTube and brochure images wait for review; open-licence images are stored `link_only` until approved. YouTube videos known only from an OSM tag are refused (channel owner not established).
- Migration 037 (`media_source_candidates`, `media_source_runs`, 7 `source_registry` rows) and the review page `/admin/media-sources` (editor+).
- The project page links the licence and source page for `cc_licence` / `public_domain` images.
- Dry-run pilot on 20 real projects (read-only): 10 got new candidates, 6 of which have no public image today; 26 new developer-site images; 3 Commons images; 1 YouTube; 53 developer-CDN images refused by those CDNs' robots.txt.

### I.2 Bugs found and fixed in integration

1. The public-access rule cache was module-level, and Next bundles route handlers separately from the server action that clears it, so a saved per-project override reached `/api/projects` only after up to 60 s. The cache is now on `globalThis` with a generation guard.
2. Admin pages were 877 px wide on phones (sr-only labels escaped the table scroll box), which broke mobile clicks on Admin → Security. Fixed with `relative` on the shared table wrapper.
3. The e2e card-enumeration address is now per Playwright project (the 10-minute budget carried over from desktop to mobile).
4. The block-list reload has a 5 s timeout and logs failures, after one run where access did not return within 60 s of a simulated expiry. Root cause not proven; it has not recurred.
5. `phase3-10-flows.spec.ts` imports its AskRera fixture when `phase2-admin` has not run. This was the cause of round 1's `explore: filters drive URL + list` failure (test order, not an app bug).

### I.3 Code review findings and status

| # | Finding | Severity | Status |
|---|---|---|---|
| 1 | The public full-map cap applied only without `bbox`/`view`; a 4-degree `view` returned all 976 located projects as full cards. Slim with no `view` returned every pin | high | **Fixed** (cap applies whatever the view; public slim needs `view`, max 1000). Checked live on :3000 by the review fix step. **Residual:** slim pins for a whole-MMR view still come back in one request (976 < 1000); pins are public by owner decision, so a tighter limit needs server-side clustering |
| 2 | HTML lists had no public page-depth cap (`/projects?page=900` returned cards); `/api/projects` could be walked past its cap by splitting the query into filters | high | **Fixed:** page-depth cap on every list page plus the daily card budget. `/projects?page=900` shows the depth notice (live check, review fix step) |
| 3 | Every anti-scraping key was the exact address, so an IPv6 client could rotate within its /64 | high | **Fixed:** `ipKey()` (/64) everywhere; auto-blocks written as the /64 CIDR. Unit-tested |
| 4 | Block list loaded at most 5000 rows with newest auto-blocks first, so an auto-block flood could evict manual blocks; unbounded growth; O(n) lookups | medium | **Fixed:** separate manual/auto loads, Map lookup, per-network and per-minute caps. **Not done:** archiving old incidents and expired blocks (reported by `security:cleanup`, not archived; needs owner approval under the never-delete rule) |
| 5 | Locality (PIN code) filter, facet options and text search revealed the locked PIN code and street | medium | **Fixed** (filters and facet options dropped, public search limited to name, developer, taluka and district). Live: `?locality=400064` ignored, `q=400064` returns 0 |
| 6 | Per-project overrides could be inferred through filters and sorts; `type` filter kept when `facts.type` is locked | medium | **Fixed** (`lockedIds`, `lockedOrder`, `type` dropped). **Residual:** the default relevance order still uses completion when completion is locked *globally* |
| 7 | With auto-block on and `TRUSTED_PROXY` unset, a direct client could get any address blocked (including a real Googlebot) | medium | **Fixed:** auto-block refused on a direct origin in production; recently verified crawlers skipped |
| 8 | A throwaway `user` account removed every volume control | medium | **Fixed in part:** per-account budget of 6000 cards/day with an admin alert. **Owner to confirm** the ceiling and whether repeat accounts should be deactivated automatically |
| 9 | Carrier-grade NAT: one abuser blocks everyone behind a shared address | low | **Fixed:** shared-address detection (6+ UA families) records instead of blocking |
| 10 | Revoking sessions or deactivating a user did not clear the session cache | low | **Fixed** (`revokeSessions` calls `forgetSession`); 60 s window remains for other processes |
| 11 | Media importer buffered unknown-length responses before checking size | low | **Fixed:** streamed with an early abort |
| 12 | YouTube thumbnails from OSM tags were labelled `official_builder` | low | **Fixed:** refused ("channel owner not established") |
| 13 | Developer-site images from any host were published directly | low | **Fixed:** direct publish only on the approved site's host (or its subdomains); others queued as pending |

### I.4 Test results

| Run | Result | Who / when |
|---|---|---|
| `npx tsc --noEmit -p .` | exit 0 | Integration; review fix step (final, after all edits); docs step (final code) |
| `npx eslint src scripts e2e` | clean | Integration (the review fix step did not re-lint the whole tree) |
| `npm test` / `npx vitest run` (full unit suite) | 95 files passed, 21 skipped; 1176 passed, 111 skipped | Integration (twice) |
| Same, after the review fixes | **97 files passed, 21 skipped; 1204 passed, 111 skipped, 0 failed** | Review fix step; re-run on the final code by the docs step with the same counts |
| DB integration tests on scratch `_test` DBs | 13 files / 67 tests passed (incl. `security/blocks.integration`, assistant, explore-map) | Integration |
| Same, after the review fixes | `blocks.integration` + `security.integration` + `explore-map.integration`: 14 passed; `developer-directory.integration`: 8 passed | Review fix step |
| Migration 036: apply, rollback, re-apply, re-run on a scratch DB | clean | Security workstream |
| Migration 037: apply, re-apply, rollback, re-apply on a scratch DB | clean | Image workstream |
| `npm run db:backup` + `npm run db:migrate` (twice) on `vpapp_mmr` | 036 and 037 applied; second run "No pending migrations" | Integration |
| Full Playwright suite, desktop + mobile (211 tests), **before** the review fixes | **190 passed, 1 failed, 3 did not run, 17 skipped** (38.8 min). The failure is `dossier-admin.spec.ts` "manual checks" (missing `VPapp/projects/` folder, I.6 item 1); the 3 not run are the rest of that serial spec | Integration (final run) |
| `e2e/security.spec.ts` (desktop + mobile), before the review fixes | 24/24 passed | Integration |
| Full Playwright suite after the review fixes | **Incomplete:** stopped at test 40 of 213; 39 passed, 1 failed (`dossier-admin`, same missing folder) | Review fix step |
| Targeted Playwright run after the review fixes: `public-access-surfaces`, `maps-search`, `security`, `directory`, `rbac-project-lock`, `public-access` (desktop + mobile) | **78 passed, 6 skipped, 0 failed** of 84 (16.5 min; fresh e2e DB, production build in `.next/e2e-docs`, :3100). Covers the wide-`view` cap, slim without `view`, HTML depth notice, locality filter ignored, per-project and global unit locks, locked map pins, the 30-minute block → expiry → repeat block, signed-in exemption, forged cookie, Blocked visitors with Unblock now | Docs step | Docs step |
| Fetch checks against an e2e build on :3100 | Anonymous and `user` get no locked fixture values (street, CTS, DIN, pending case) from `/projects/[slug]`, `/compare`, `/developers/[slug]` (HTML and RSC), `/api/projects`, `/api/projects/map` (full and slim), `/map/cards`, `/facets`, `/search/suggest`, `/projects`, `/`; agent sees them with `private, no-store`; page 51 capped; Googlebot 200 under the default threshold; signed-in `user` 200 requests in a burst all 200; block #1 (30 min, detailed incident), `/login` open, forged cookie 403, access back 19 s after a simulated expiry, block #2 (`repeat_number` 2) shown in the grouped view | Integration (before the review fixes) |
| Live checks on :3000 (anonymous GETs) after the review fixes | wide `view` full cards: 100 + `X-Result-Capped: 1`; slim without `view`: 0; slim with MMR view: 976; `?locality=400064`: total 22674 (filter ignored); `q=400064`: 0; `q=lodha`: 223; `/projects?page=900`: depth notice | Review fix step |
| COOP, production build on :3300, Playwright Chromium, 5 fresh contexts per cell | Headed FCP 368–524 ms for all three variants; headless `same-origin` about 6.5 s, `same-origin-allow-popups` about 5 s, none about 0.35–0.4 s. COOP stays `same-origin` | Security workstream |
| Image importer: `--apply` on a scratch DB (4 developer-site images published, 1 brochure and 1 YouTube queued, Commons skipped without contact URL); review actions on the scratch copy; 20-project dry run on `vpapp_mmr` (43 requests, nothing written) | as described | Image workstream |

### I.5 Performance (round2-after vs before)

Method as in §E.3, plus `--no-coop` (`--disable-features=CrossOriginOpenerPolicy`, recorded in the file), production build on :3200, 3 runs, medians. Measured by the perf workstream at 2026-11-24 07:14 UTC while other workstreams were loading the host, before the review fixes (which did not touch the map client). Files: `docs/perf/round2-after.json`, A/B profiles in `docs/perf/round2-ab.json`.

| Page | Run | FCP | LCP | Long tasks (ms) | TBT | JS bytes |
|---|---|---|---|---|---|---|
| `/` | Before (baseline) | 336 | 712 | 6 (423) | 123 | 539,186 |
| | Round 1 after, COOP off | 380 | 1,008 | 13 (1,474) | 745 | 541,213 |
| | **Round 2 after, COOP off** | 564 | 936 | 12 (1,367) | 717 | 541,301 |
| `/projects` | Before | 364 | 364 | 2 (133) | 33 | 203,478 |
| | Round 2 after | 476 | 476 | 2 (322) | 222 | 204,579 |
| `/projects/solitaire-b-p51700000197` | Before | 316 | 316 | 1 (91) | 33 | **530,467** |
| | Round 2 after | 380 | 380 | 2 (277) | 177 | **219,104** |
| `/builders` | Before | 232 | 232 | 0 (0) | 0 | 203,478 |
| | Round 2 after | 320 | 320 | 2 (176) | 76 | 204,579 |
| `/areas` | Before | 304 | 304 | 1 (50) | 0 | 203,478 |
| | Round 2 after | 492 | 492 | 2 (199) | 99 | 204,579 |

Zoom sweep on `/`: 0 map requests in every run (before and after). Sweep long tasks: before 0–65 ms; round 2 after 2,529 / 3,162 / 3,096 ms. A home-only run at a quieter moment gave 676 ms load and 122–172 ms sweep.

Findings:
- **The MapView pixel-ratio re-clamp is ruled out:** six interleaved A/B runs gave a median sweep busy time of 3,171 ms with it and 3,166 ms without it.
- The sweep long tasks are MapLibre drawing frames under software WebGL (SwiftShader). They sit near the 50 ms long-task threshold, so their count swings with host load (0 to 20–30 tasks). No app code path changes with host load; map requests stayed at 0.
- **Fixed:** developer-badge drawing on the map. Each of the 40 badges made its own canvas and read it back; `getImageData` cost 456 ms. A shared context per badge size (`willReadFrequently`) cut readback to 46–81 ms and canvases from 40 to 2.
- The remaining load cost on `/` is MapLibre's own WebGL setup and rendering plus host noise. The round-2 numbers above **cannot be compared reliably** with the baseline, because the host was busy; the like-for-like comparisons are in `round2-ab.json`. The project page still downloads 219 kB of JS instead of 530 kB.
- **COOP:** the ~6 s first-navigation stall happens only in headless Chromium (table in I.4). Not yet checked in a normal desktop Chrome outside Playwright or on a phone.

### I.6 Round 1 open items (§E.4, §F.5): status

| Item | Status | Verified by |
|---|---|---|
| F.5.1 Full e2e after the round-1 fixes; `explore: filters drive URL + list` | **Resolved.** Cause: test order (missing fixture). Spec now seeds its fixture | Perf workstream (20/20 with phase2-admin); integration full run (190 passed, failure unrelated) |
| F.5.2 / E.4.1 `/` long-task regression | **Partly resolved:** re-clamp ruled out, badge readback fixed; remaining cost is MapLibre under SwiftShader and not attributed to app code | Perf workstream (CPU profiles) |
| F.5.2 / E.4.2 COOP navigation cost | **Partly resolved:** headless-only in Playwright Chromium; real desktop Chrome and phone not checked | Security workstream |
| F.5.3 Policy did not cover `/compare`, map/card APIs, assistant | **Resolved** | Integration (fetch checks and full e2e); review fix step (live checks) |
| F.5.4 Auto-block acceptance check | **Resolved:** auto-block on; block, expiry and repeat block shown | Integration (fetch checks; `security.spec` 24/24) |
| F.5.5 YouTube embed under COOP/CORP | Open | — |
| F.5.6 Staff-session smoke test on the owner's dev server | Open | — |
| F.5.7 Stale servers and scratch DBs | **Resolved** | Done by the lead (reported); every round-2 step stopped only its own servers and dropped its own scratch DBs |
| F.5.8 `next-env.d.ts` / `tsconfig.json` build side effects | **Resolved** | Docs step (both files hold only `.next/types` paths) |
| F.5.9 Concurrent email-only buyers | Open | — |
| E.4.3 Admin pages with MapLibre in first load | Open | — |
| E.4.4 Gallery images without responsive `sizes`/`srcset` | Open | — |
| §H "Restricted data is not returned by public APIs" | Now **Verified** under the default policy, with the residuals in I.7 (public map pins by owner decision) | Integration fetch checks |

### I.7 Still open

1. **The owner's `VPapp/projects/` folder** (90 MahaRERA screenshots used by the due-diligence source-file viewer) is in the Windows Recycle Bin; it was deleted on 2026-11-24 at 12:51, before integration, by an unknown process. Nobody restored it. `dossier-admin.spec.ts` "manual checks" fails, and its 3 remaining serial tests do not run, until it is restored (Recycle Bin → `projects` → Restore to `C:\xampp\htdocs\VPapp`).
2. **Full e2e after the review fixes** has not been completed. The six most affected specs passed (78 passed, 6 skipped, 0 failed; docs step), but the other specs have not been re-run on the final code.
3. **Set `TRUSTED_PROXY` before launch.** Without it, production refuses auto-blocks and per-IP limits can be dodged.
4. **Owner decisions:** the card budgets (3000/day anonymous, 6000/day per customer account) and whether repeat customer accounts should be deactivated automatically; whether archiving old block incidents is allowed.
5. **`images:import` npm script** not added (package.json was off-limits): `"images:import": "tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts"`. `--apply` on `vpapp_mmr` was not run and needs the owner's direct go-ahead; Commons downloads need `MEDIA_SOURCES_CONTACT_URL`. `/admin/media-sources` signed in was only covered by the "every admin page renders" e2e check.
6. **Residual leaks by design or pending design:** whole-MMR slim pins in one request (976 pins; public by owner decision); relevance order uses completion when completion is locked globally.
7. Limiter, risk and card-budget counters are in memory, per process.
8. `/` load long tasks above the round-1 baseline in the headless lab (I.5); COOP not checked in a real browser.
9. Build artefacts on disk, safe to delete: `apps/web/.next/e2e-r2`, `.next/perf-r2`, `.next/e2e-perf`, `.next/e2e-docs`, `apps/web/test-results`.
