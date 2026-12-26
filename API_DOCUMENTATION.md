# API Documentation

All endpoints return JSON (unless noted), validate input with Zod, and read only **published, non-personal** data unless the caller has the required role. Public endpoints are rate-limited per IP; the limiter is in-memory and per process.

Updated 2026-11-24 for the production-ready pass (CRM, public-access policy, security gate). Source of truth: the route files under `apps/web/src/app/api/` and the server actions named below.

**Global gate (`src/proxy.ts`, since 2026-11-23).** Every request except static assets and crawler files passes a global gate before it reaches a route: block/allow list (blocked IP: `403`), per-IP sliding-window limits (defaults: pages 120/min with a 40-per-10 s burst, all `/api/*` 300/min, form posts and server actions 60/min, verified Googlebot/Bingbot 600/min; prefetches weigh 0.2), and risk signals. Over the limit: `429` with `Retry-After` (JSON `{"error":"Too many requests"}` on `/api/*`). **Since 2026-11-24 these gate limits, risk scoring and automatic blocks apply to signed-out visitors only:** the proxy validates the `vp_session` cookie against `sessions`, and a validated session (any role, including `user`) is exempt. A forged, expired or revoked cookie counts as signed out. Manual blocks and the route-level limits below apply to everyone. Counters and blocks are keyed by the IPv4 address or the IPv6 /64. An automatically blocked address gets `403` everywhere except `/login`. Never limited: `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/_next/*`, `/uploads/*`, `/brand/*`, `/vendor/*`, favicons, `/api/health`. Every response has an `X-Request-Id`. The route-level limits below apply in addition. Thresholds are admin-editable (Admin → Security).

## Public

| Method | Path | Purpose | Limit |
|---|---|---|---|
| GET | `/api/health` | Liveness. **Anonymous callers get only `{"status":"ok"}`** (or `"degraded"` with 503). Admins (session) or `Authorization: Bearer <HEALTH_TOKEN>` (24+ chars) also get `checks`: env, smtp/ai configured (never values), database, migration count. `Cache-Control: no-store` | exempt from the gate |
| GET | `/api/projects` | Paged list (24/page). Public callers (signed out or role `user`) get at most page 50 (`PUBLIC_API_MAX_PAGE`); deeper pages return `items: []` with `X-Result-Capped: 1`. Each card sent counts against the public daily card budget; over budget: `items: []`, `capped: "budget"` in the body (the explore panel then shows "Daily browsing limit reached"), `X-Result-Capped: budget`, `Cache-Control: private, no-store`. Budget (2026-11-25): 3000 cards a day per visitor (address or IPv6 /64, plus a User-Agent hash) and 30,000 for the whole address, so phones behind one carrier-NAT address do not share one budget. In development, loopback callers are exempt. Locked fields (public-access registry, same keys as the project page) come back `null` | 120/min |
| GET | `/api/projects/map` | GeoJSON FeatureCollection of **located** projects only (verified or approved OSM). Same filters. Feature properties: `id, slug, name, status, developer, completion (YYYY-MM), units, loc` plus `area` (taluka, else district), `ptype`, `priceMin` (INR or null), `priceConf`, `ini` (developer initials for the pin badge, else first 2 letters of the project name); locked values are `null`. **Full cards** (no `slim`): public callers get at most 100 features per request **whatever `bbox`/`view` is sent** (`PUBLIC_MAP_FULL_CAP`), each counting ¼ card against the daily budget; staff get up to 1000 when unbounded. **Slim pins** (`slim=1`, the main map): public callers must send `view=w,s,e,n` (without it: an empty collection and `X-Result-Capped: 1`) and get at most 1000 pins (`PUBLIC_MAP_SLIM_CAP`, ordered by area rank). `X-Result-Capped: 1` whenever a response was cut. When `lists.mapPins` is locked for a project, its features are dropped for the public | 120/min |
| GET | `/api/projects/map/cards?ids=1,2,…` | Full popup-card properties for up to 100 located projects (locked values `null`) | 240/min; signed-out visitors also have a budget of 1500 card ids per 10 min per address (over budget: 429 and a `bot.enumeration` security event); role `user` uses the per-account daily card budget instead |
| GET | `/api/projects/facets` | Taluka / locality / village options for the current filters. While `header.address` is locked (default), public callers get **no** locality (PIN code) or village options. Since 2026-11-24 the response also has `filters: {districts, statuses, types, years, units}`, where each is a list of `{value, count}`. Each dimension is counted with every other filter applied but not its own, and the map view is ignored. The explore filters use it to show counts and to hide or disable empty options. `types`, `years` and `units` are `null` when that field is locked for the caller | 240/min |
| POST | `/api/track/project-view` | Beacon from the project page (`p=<project id>`, optional `np=1` for Do Not Track / GPC). Same-origin only; prefetches, bots, staff and unpublished projects are not counted. Always `200 {counted, reason?}`. Writes `project_view_daily` / `project_view_seen` (see DATABASE_SCHEMA.md). Sets the `vp_vid` cookie unless the visitor opted out | 60/min |
| GET | `/api/search/suggest?q=` | Up to 15 suggestions: RERA IDs, areas, developers, projects (each with `href`). The street-address line is shown only when `header.address` is public; otherwise the taluka/district | 240/min |
| GET | `/api/geo/boundaries?level=district\|taluka` | Boundary GeoJSON (OSM, ODbL) | 30/min; cached 24 h |
| GET | `/api/infra?layer=metro_station\|rail_station\|airport\|highway` | Station / airport points (Wikidata, CC0) or highway lines (OSM, ODbL); see below | 60/min; cached 24 h |
| GET | `/sitemap.xml` | Published public pages, including `/projects` and `/areas`, with `lastModified` for areas, builders and developers | exempt |
| GET | `/robots.txt` | `*` plus explicit groups for Googlebot, Bingbot, GPTBot, ClaudeBot, PerplexityBot, Google-Extended and CCBot: allow `/` and `/llms.txt`; disallow `/admin`, `/api/`, `/account`, `/login`. Sitemap and Host lines | exempt |
| GET | `/llms.txt` | `text/plain; charset=utf-8` guide for AI assistants: public surfaces and published districts only (a filter refuses the words admin, risk, dossier, crm). `Cache-Control: public, max-age=3600` | exempt |

**AI assistant:** `src/lib/assistant.ts` and `scripts/ai-eval.ts` still exist, but as of 2026-11-24 there is no `/api/assistant` route or `/assistant` page under `src/app`, so the rows for it were removed from this table. The library now applies the public-access policy: `ask(history, question, viewer = null)` resolves it once, tools default to the public view, and locked values come back as `"Locked"`.

### `/api/infra` response contract

GeoJSON `FeatureCollection`. Features with status `unknown` are never returned. An unknown or unpublished layer returns an empty collection; a malformed `layer` returns 400; a database error returns 503.

| Layer | Geometry | `properties` |
|---|---|---|
| `metro_station`, `rail_station`, `airport` | `Point` `[lng, lat]` | `{name, status, year, ref}`: `year` = expected opening year (null when operational), `ref` = source URL (Wikidata). Unchanged |
| `highway` | `LineString` `[[lng, lat], …]` (simplified to ~9 m, 6 decimals) | `{name, ref, status, source}`: `name` = road name (falls back to the ref), `ref` = road number such as `NH48` / `SH42` (or null), `status` = `operational`, `source` = OSM way URL (first way of a merged line) |

Highway lines are OSM `highway=motorway|trunk|primary` ways that have a name or a ref, merged where consecutive ways share the class, name and ref. They are display-only: "nearby" distances on project pages use point layers only. Attribution: © OpenStreetMap contributors (ODbL).

### Filter parameters (shared by list, map and the explore page URL)

| Param | Values | Default |
|---|---|---|
| `q` | Free text (name/developer/area words) or an exact RERA ID | — |
| `status` | Comma list of `active` (ongoing + extended), `completed`, `inactive` (lapsed, deregistered, abeyance). Empty value = all | `active` |
| `type` | `residential,commercial,mixed,plotted,others` | all |
| `district`, `taluka` | Area slugs (e.g. `thane`, `kalyan`) | — |
| `zone` | `navi-mumbai` (pincode rule, indicative) | — |
| `developer` | Developer slug | — |
| `from`, `to` | Completion year range | — |
| `minUnits` | Integer | — |
| `located` | `1` = only projects with a map location | — |
| `sort` | `relevance`, `completion_asc`, `completion_desc`, `units_desc`, `registered_desc`, `name_asc` | `relevance` |
| `page` | 1… | 1 |

The map viewport is kept in the URL hash: `#map=zoom/lat/lng/bearing/pitch`.

Two further filters exist: `locality` (a PIN code) and `village`, set by the Explorer's location dropdowns.

**Public callers (signed out or role `user`), since 2026-11-24** (`publicFilters` in `src/lib/access.ts`). A filter or sort that would reveal a locked value is silently ignored:

| Locked key (global) | Ignored for the public |
|---|---|
| `header.address` (locked by default) | `locality`, `village`; `q` matches only name, developer, taluka and district (never street, PIN code or village) |
| `facts.type` | `type` |
| `facts.units` | `minUnits`, `sort=units_desc` |
| `facts.completion` | `from`, `to`, `sort=completion_asc/desc` |
| `registration.dates` | `sort=registered_desc` |
| `lists.mapPins` | `bbox`, `view` |

A **per-project** override that locks one of these values removes that project from results matching the related filter, and the related sort treats its value as unknown. Known residual: the default `relevance` order still uses completion when completion is locked globally.

**Public list limits on HTML pages too:** `/projects`, `/areas/...`, `/developers/[slug]` (entity and brand views) and `/builders/[slug]` show at most 50 pages (`PUBLIC_MAX_PAGE`) to public visitors; deeper pages show a notice and no cards. Every card counts against the daily card budget: **3,000 per day per address** for anonymous visitors (IPv6: per /64; over budget logs `bot.card_budget`, which also feeds the risk score) and **6,000 per day per account** for role `user` (logs `bot.card_budget_user` and emails `ADMIN_EMAILS` once per account per day). Staff (agent+) are never capped and get `Cache-Control: private, no-store` on JSON; public JSON keeps its public cache headers. Budget counters are in memory, per process.

## Server actions (forms; not public JSON APIs)

| Action | Who | Purpose |
|---|---|---|
| `submitEnquiry` | anonymous visitors and buyers (`user`) | Validated enquiry. Consent is required, plus a phone or email. Honeypot field; 5 per 10 min per IP. **Agents, editors and admins are refused** with a neutral error before anything is stored (the form is not rendered for them either). Stored as a CRM lead in one transaction (buyer found by phone, then email, or created; stage `new_lead`; `lead_source` `website`; stage history, timeline event and audit row), then emailed to `ENQUIRY_NOTIFY_TO`. A save failure returns a form error and keeps the typed values |
| contact form action | anyone | Same pipeline with `lead_source = contact_form` |
| `toggleSavedProject`, `saveSearch`, `deleteSavedSearch` | signed-in user | Saved items |
| `loginAction` | anyone | Email one-time code. Per-email limit 5 codes/h; per-IP limits 10 requests/h and 30 verifications/15 min |
| MPIN sign-in | anyone | Identifier + 6-digit MPIN; per-account lockout and 20 attempts per 15 min per IP |
| Return-to (`next`) | both sign-in forms | After sign-in the user goes to `safeNext(next)` when it is a safe same-origin path, else to the role home (`/admin` for agent, editor and admin; `/account` for user). `safeNext` (`src/lib/access.ts`) rejects `//`, `/\`, backslashes, schemes, raw or %-encoded control characters, `%2f`, `%5c`, `/login` and input over 512 characters |
| CRM lead actions (`src/app/admin/leads/actions.ts`) | agent+ (scoped) | Move stage (Kanban drag or select, with an `expectedFrom` check), stage form, assign/priority/note, mark spam, log contact, add/complete follow-up, schedule/update site visit, add offer, save closing, set document status, create lead; archive is admin only. Agents act only on leads assigned to them; the library re-checks scope inside a transaction with `SELECT … FOR UPDATE` |
| CRM buyer actions (`src/app/admin/buyers/actions.ts`) | agent+ (scoped) | Create, update, link project; archive is admin only |
| `markReadAction` | agent+ | Mark own notifications read |
| `accessRuleAction` (`src/app/admin/public-access/actions.ts`) | admin | Set or reset a global or per-project public-access rule; sensitive unlocks need `confirmed=1`; audited `access.rule.set` / `access.rule.reset` |
| Security actions (`src/app/admin/security/actions.ts`) | admin | Add a block/allow rule (reason and confirmation required; refuses the admin's own IP, loopback, and ranges broader than /16 IPv4 or /32 IPv6), revoke (never deletes; reason required), save thresholds (including `auto_block_minutes`, 1–1440). Blocked-visitor actions on an offender (2026-11-24): **Unblock now**, **Block permanently**, **Mark as allowed**, each with a reason and a confirmation tick. Audited `security.block`, `security.allow`, `security.unblock`, `security.settings`, plus `security.offender_<action>` |
| Media-source actions (`src/app/admin/media-sources/actions.ts`) | editor+ | On an image candidate: Approve (note and confirmation tick required; open-licence images switch to `cc_licence` / `public_domain`), Reject, Set as cover, Back to pending. Audited |
| Admin imports, locations, projects, media, users | see roles below | Each action re-checks the role on the server |

## Roles

| Role | Can |
|---|---|
| (anonymous) | Public pages. On `/projects/[slug]` and on every list, map, search, compare, area, developer and assistant surface (2026-11-24): what the public-access policy allows (defaults: header, overview, key facts without address/location, MahaRERA registration); every other module is locked and its content is never sent |
| user | Same project-page view as anonymous. Save projects/searches, see own enquiries, send enquiries |
| agent | Full project dossier, no enquiry form. CRM: own dashboard, leads, buyers, follow-ups, site visits, negotiations, closing and notifications, **only for leads assigned to them**. No Agents, Reports, Users, Security or Public access |
| editor | Plus: all leads and buyers, assignment, Agents and Reports pages, project editing (with sources), location review and manual pins, media and rights, phase grouping, data quality, audit log (owner decision 4: full CRM access kept) |
| admin | Plus: registry imports (upload/publish), bulk location approval, users and roles, reopening Won/Lost leads, archiving leads and buyers, Admin → Security, Admin → Public access |

Signed-in users without the required role get a 404 on admin pages; anonymous users are redirected to `/login`.

## Admin JSON APIs (staff)

These return `404` (not 401/403) without the required role, are scoped on the server and send no-store caching. A database error returns 503.

| Method | Path | Who | Response |
|---|---|---|---|
| GET | `/api/admin/crm/metrics` | agent+ | `{scope: "own" or "all", metrics, projects?}`. Agents get figures for their own leads only; `projects` (counts) only for editors and admins. 120/min per IP |
| GET | `/api/admin/crm/leads?segment=&q=&source=&priority=&agent=&from=&to=&sort=&dir=&page=` | agent+ | `{page, perPage: 50, total, leads: [{id, name, phone, email, stage, spam, priority, source, type, budget, project, assignee, createdAt, stageChangedAt, lastContactAt, nextFollowUpAt}]}`. Agents only ever receive their own leads; the `agent` filter is honoured for editors and admins only. 120/min per IP |
| GET | `/api/admin/dd/files/:id` | staff | Streams an original source file. Per-user limits 120/min and 1500/h; audited `dd.file_view` (once per user and file per 30 min) plus an export security event |
| GET | `/api/admin/geocode` | editor+ | 30/min |

## Admin pages added 2026-11-23

`/admin` (CRM dashboard; the agent dashboard for agents), `/admin/leads`, `/admin/leads/[id]`, `/admin/leads/board` (Kanban), `/admin/leads/new`, `/admin/buyers`, `/admin/buyers/new`, `/admin/buyers/[id]`, `/admin/follow-ups`, `/admin/site-visits`, `/admin/negotiations`, `/admin/closing`, `/admin/agents` (editor+), `/admin/reports` (editor+), `/admin/notifications`, `/admin/security` (admin), `/admin/public-access` (admin). `/admin/enquiries` now redirects to `/admin/leads` and keeps its query string (`status` maps to `segment`, `assigned=unassigned` to `agent=unassigned`).

Added 2026-11-24: `/admin/media-sources` (editor+; image candidates from the importer). `/admin/security` gained the "Blocked visitors" section. `/admin/projects/[id]` gained a "Visitors & leads" section: views, unique and signed-in visitors, saves, enquiries by stage and source, site visits, won and lost, recent leads, plus forms to add and update leads. Agents (agent+) can open this page and see only the project header and this section; editors and admins see it first, followed by the full editor.

**Rate limits (2026-11-25):** the per-minute limits above, the proxy's page and API limits, and the map-card budget are counted per visitor: address (IPv6 /64) plus a User-Agent hash. A whole-address ceiling of 10× applies on top, so many phones behind one carrier-NAT address no longer share one limit, while User-Agent rotation from one address stays capped. `crm-api` and `geocode` stay strictly per address.

## Response headers (`next.config.ts`, `src/proxy.ts`)

All routes: CSP, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, `X-Permitted-Cross-Domain-Policies: none`, and `Cross-Origin-Resource-Policy: same-site` (`cross-origin` on `/uploads/*`). Production adds HSTS `max-age=31536000; includeSubDomains` (no preload). `/admin/*`, `/account/*` and `/login` add `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`; `/api/*` adds `X-Robots-Tag: noindex`. `/robots.txt`, `/sitemap.xml` and `/llms.txt` carry no `X-Robots-Tag`.

## CLI (server shell)

| Command | Purpose |
|---|---|
| `npm run db:migrate [-- --status] [-- --to=NNN]` | Apply SQL migrations (`--to` stops after migration NNN) |
| `npm run import:maharera -- <csv> [--publish]` / `-- --publish-id <n>` | Registry import (dry run, then publish) |
| `npm run geo:boundaries [-- --overpass]` | District/taluka boundaries from OSM (Nominatim; `--overpass` also searches admin relations inside each district) |
| `npm run geo:osm-locate` | OSM name-match location candidates → review queue (needs the Overpass API) |
| `npm run geo:infra` | Metro/rail stations and airports from Wikidata |
| `npm run geo:highways` | Highway/expressway lines from OSM (Overpass mirrors; tile cache; refuses to replace the layer with partial data unless `--allow-partial`) |
| `npm run db:backup` | Gzipped mysqldump with rotation |
| `npm run security:cleanup [-- --apply] [-- --days=N]` | Delete `security_events` older than the retention (default 90 days, minimum 30). **Dry run unless `--apply`.** Never touches sessions, auth_otps, ip_blocks, security_block_incidents or audit_log; it reports the size of `ip_blocks` and `security_block_incidents` |
| `npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts [--apply] [--limit N] [--project id,id] [--source s] [--max-per-project N] [--json out.json]` | Project-image importer ([docs/IMAGE_SOURCES.md](docs/IMAGE_SOURCES.md)). **Dry run unless `--apply`** (fetches pages and checks robots.txt, downloads no image, writes nothing). No npm script yet; the proposed one is `images:import` |
| `npm run perf:vitals -- <baseUrl> <out.json> [--runs=3] [--cpu=1]` | Lab performance probe (Playwright chromium) against a production build on a port other than 3000 |
| `npm run ai:eval` | Assistant behaviour eval (**calls the Claude API; costs money**) |
