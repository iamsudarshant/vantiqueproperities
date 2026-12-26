# VPapp: Production-Ready Implementation Plan

Date: 2026-11-23. Specs: `prompt/update-whole-application.md` (§3–§16) and `prompt/universal_application_security_anti_scraping_prompt.md` (§5–§26).
The other `prompt/*.md` files are generic agent personas, and their rules (tests, no secrets, docs) are applied throughout.

The owner's decisions are binding and override the spec where they conflict:

1. The public lock applies to the project page only.
2. Roles stay user < agent < editor < admin. Sales Agent means agent and Administrator means admin. Agents and admins get no enquiry form.
3. The CRM extends `enquiries` and `enquiry_events` instead of duplicating them.
4. Security must not block real search crawlers. It runs on a single host with no Redis.
5. Data is never deleted. Migrations are additive and each has a documented rollback.

The owner's dev server on :3000 must never be killed. Tests and perf builds use other ports (Playwright 3100, perf 3200).

## 0. Verified baseline (read from code on 2026-11-23)

| Claim | Evidence |
|---|---|
| The page decides who is staff via `const team = hasRole(user,"agent")`. The dossier is fetched for every visitor. | `apps/web/src/app/projects/[slug]/page.tsx:171`, `:181` (getProjectProfile), `:184` (getProjectDossier) |
| Only finalRecommendation is locked for the public. | page.tsx `:193`, `:553-556` |
| ProjectMap is rendered eagerly, and the JSON-LD includes `geo`. | page.tsx `:494`, `:226` |
| EnquiryForm and MobileEnquireBar render for every role. | page.tsx `:566`, `:571` |
| The email-OTP login always redirects to `/account`. The MPIN login sends agents and admins alike to `/admin`. A signed-in user who opens the login page goes to `/account`. | `login/actions.ts:39,60`, `login/page.tsx:12` |
| `verifyLoginCode` returns `{ok, error?}` and no role. | `lib/auth.ts:83` |
| X-Forwarded-For is trusted unconditionally. | `lib/rate-limit.ts:28`, `lib/auth.ts:42` |
| The JsonLd escape does nothing: `.replace(/</g, "<")` replaces `<` with `<`. | `components/content/JsonLd.tsx:3` |
| No `src/proxy.ts` or `src/middleware.ts` exists. | ls |
| The latest migration is `031_builders.sql`. There are two files prefixed 029. There is no `db/rollback/` folder. | `db/migrations` |
| Without `slim=1`, `/api/projects/map` returns full card properties. | `app/api/projects/map/route.ts` |
| `backdrop-blur` is used in AdminNav, DossierNav, CompareTray, SiteHeader and SettingsForm. | grep |
| These files exist: `components/icons.tsx` (re-exports phosphor, one Lock icon), the admin routes (no CRM routes) and the `package.json` scripts (no perf, crm or security scripts). | ls / grep |

## 1. Per-feature plan

### F1. RBAC: project-page lock (spec §3.1, §15 Public)

- **Existing:** The whole dossier is fetched, rendered and serialized for the public. Collapsible only hides content with `hidden`. The overview shows riskBand and coverage. The Key facts block shows the address and lat/lng. The hero shows the full address. The JSON-LD includes geo.
- **Changes:**
  - A new `lib/access.ts` becomes the single policy module.
  - When `!team`, the page skips getProjectProfile, getProjectDossier, getProjectMarket, LegalSection, nearbyInfra and ProjectMap.
  - The public sees the header, the overview (media images and videos) and Key facts without Address or Location. The MahaRERA registration card is public, including its change history.
  - Every other module renders as `<LockedModule>` with no children.
  - DossierNav gets a `locked` state.
  - The public hero shows taluka and district, not the street address.
  - The public JSON-LD drops `geo`, `streetAddress` and `postalCode`. Locality and region stay (see the approvals in section 5).
- **Files:** rbac workstream (section 2).
- **DB:** none.
- **API:** none. The public map and list APIs stay public with lat/lng (owner decision 1).
- **Tests:** `e2e/rbac-project-lock.spec.ts` and `src/lib/access.test.ts`. Update `e2e/vantique-maps.spec.ts:98-108`, `e2e/dossier-admin.spec.ts:160-175` and `e2e/admin-record-editor.spec.ts`.

### F2. RBAC: Sales Agent and Admin views (spec §3.2, §3.3, §7)

- **Existing:** Staff see the enquiry form. Agents and admins both land on `/admin`, and there is no `next` return-to parameter.
- **Changes:**
  - Hide EnquiryForm and MobileEnquireBar server-side for `hasRole(user,'agent')`, with a two-column grid when the aside is absent.
  - `submitEnquiry` rejects agent-and-above with a neutral error.
  - Login lands each role on `safeNext(next) ?? homeForRole(role)`:
    - admin, editor and agent go to `/admin`, where the CRM workstream renders the agent dashboard for agents;
    - user goes to `/account`.
  - `next` is validated: a same-origin path starting with `/`, never `//` or `/\`.
- **Tests:** `e2e/mpin.spec.ts` (redirects), `app/actions/engagement.test.ts`, `access.test.ts` (safeNext open-redirect cases).

### F3. Admin dashboard and navigation (spec §4)

- **Existing:** `/admin` shows only registry stats and redirects agents to `/admin/enquiries`. AdminNav is a flat list of 22 items.
- **Changes:**
  - Admins and editors get CRM cards: Total, Published and Draft projects; buyers; leads; New; Active; Follow-ups due; Visits; Negotiations; Won; Lost. The registry stats stay below.
  - Agents get the agent dashboard (§7).
  - AdminNav is grouped into a "CRM" section (spec §4.2 order) and a "Data & content" section, and gains Security (admin only, for the security workstream) and a Notifications unread badge.
- **Files:** crm. **Tests:** `e2e/crm.spec.ts`.

### F4. Buyers, Leads and Kanban CRM (spec §5, §6, §11, §12)

- **Existing:** `enquiries` has the statuses new/contacted/qualified/visit/won/lost/spam and `assigned_to`. Agents are scoped to their own leads in `/admin/enquiries`. `enquiry_events` is the event log.
- **Changes:**
  - Migration `032_crm.sql` (section 3.2).
  - New modules under `lib/crm/*` and a shared `lib/audit.ts`.
  - `createEnquiry` becomes transactional and creates or links a buyer.
  - New routes: `/admin/buyers`, `/admin/leads`, `/admin/leads/[id]`, `/admin/leads/board`, `/admin/follow-ups`, `/admin/site-visits`, `/admin/negotiations`, `/admin/closing`, `/admin/agents`, `/admin/reports`, `/admin/notifications`, and `/api/admin/crm/*` (GET JSON).
  - `/admin/enquiries` stays as an alias that redirects to `/admin/leads` and preserves its query string. E2E specs and the email link keep working.
  - The Kanban uses native HTML5 drag-and-drop plus a "Move to…" select for keyboard and touch. Moves use `useOptimistic`, a server action with `SELECT … FOR UPDATE` and an `expectedFrom` check. A rejected move restores the card.
  - Notifications are generated lazily (`INSERT IGNORE` with a dedupe_key) on admin layout load, throttled to once per 5 minutes per user. They are in-app only. Email waits for SMTP.
- **Tests:** `lib/crm/pipeline.test.ts`, `lib/audit.test.ts`, `lib/crm/leads.integration.test.ts` (opt-in like the existing integration tests), `e2e/crm.spec.ts`. Update `lib/enquiries.test.ts`, `lib/security.integration.test.ts:97-122`, `e2e/phase3-10-flows.spec.ts` and `e2e/qa-admin-regressions.spec.ts`.

### F5. Project management (spec §8)

- **Existing:** `/admin/projects` with an editor, `is_published`, bulk tools and audit.
- **Change:** only the Published/Draft counts on the dashboard (crm). Nothing else; it is already met.

### F6. SEO, AEO, GEO, LLMO, SXO and VSO (spec §9)

- **Existing:** robots and sitemap exist. Canonicals are present. JSON-LD covers Residence, Breadcrumb, FAQ and Article. There is no Organization or WebSite markup and no llms.txt. The JsonLd escape is broken.
- **Changes:**
  - Fix JsonLd.
  - Add Organization and WebSite (with SearchAction) JSON-LD in the root layout.
  - Add an `app/llms.txt/route.ts` that lists public surfaces only.
  - robots: keep `*` allow `/`. Disallow `/admin`, `/api/`, `/account`, `/login`. Allow `/llms.txt`. Remove `/compare` from disallow so its noindex is seen. Add explicit Googlebot and Bingbot groups that mirror `*`.
  - sitemap: add `/projects` and `/areas`, and `lastModified` for areas, developers and builders.
  - A public FAQ component built from public fields only, plus helpers that build the project JSON-LD and FAQ data. rbac mounts them.
  - Project metadata gains og:url, an image and a twitter card.
  - X-Robots-Tag headers come from security in next.config.ts.
- **Tests:** `components/content/JsonLd.test.tsx`, `lib/seo/project-jsonld.test.ts`, `e2e/seo.spec.ts` (robots, sitemap, llms.txt, JSON-LD validity, `<script` breakout).

### F7. Frontend performance (spec §10)

- **Existing:**
  - ProjectMap statically imports MapView and maplibre (about 1.1 MB).
  - There is no DPR clamp.
  - A resize fires moveend, which refetches pins and calls setData.
  - Explorer re-renders everything on hover.
  - Collapsible dispatches a synthetic window resize.
  - Fixed layers over the map use backdrop-blur.
  - getProject and getCurrentUser run twice per request.
- **Changes:**
  - ProjectMap uses `next/dynamic` with `ssr:false`, mounted by an IntersectionObserver.
  - MapView: `pixelRatio: Math.min(devicePixelRatio, 2)` with a re-clamp when the resolution media query changes; a resize-only moveend skips report(); a ref guard stops setData being called twice for the same points.
  - Explorer and ResultCard use memo, useCallback and useMemo.
  - Remove the synthetic resize from Collapsible.
  - Replace the blur with solid `bg-surface/95` on CompareTray and SiteHeader. DossierNav belongs to rbac and follows the same rule (contract C7).
  - Gallery images get responsive sizes, and directory logos get width and height.
  - `cache()` on getProject (rbac) and getCurrentUser (security).
  - A measurement script `scripts/perf/vitals.mjs` produces before/after numbers.
- **Tests:** existing explore and admin-pin e2e must pass. vitals output is recorded in the final report.

### F8. Security and anti-scraping (security spec §5–§15, §26)

- **Existing:**
  - Per-route in-memory fixed-window limits.
  - XFF trusted unconditionally.
  - No global gate, block list, security_events table or Security admin page.
  - No COOP or CORP header, and no no-store on authenticated HTML.
  - `/api/health` is public and detailed.
  - The DD file route has no audit or rate limit.
  - Unlimited bulk map dump without slim, and the cards endpoint can be enumerated at 600 requests a minute.
- **Changes:**
  - Migration `033_security.sql`.
  - `lib/security/{ip,limiter,blocklist,events,crawler,risk,admin}.ts`.
  - `src/proxy.ts`, a Next 16 global gate on the Node runtime.
  - Trusted-proxy IP extraction.
  - Verified crawlers by reverse and forward DNS.
  - A risk score with temporary escalating auto-blocks.
  - `/admin/security`.
  - Hardened headers.
  - `/api/health` reduced to `{status}` for anonymous callers.
  - Caps and limits on the map, cards, boundaries and infra APIs.
  - Audit and rate limit on the DD file route.
  - Security events for login, MPIN, 429s, authz failures and exports.
  - A cleanup script.
- **Tests:** `lib/security/*.test.ts` (dns mocked), `e2e/security.spec.ts` (Googlebot UA from loopback gets 200; a blocked IP gets 403; static assets are not limited).

### F9. Audit logging and notifications (spec §12)

- crm creates `lib/audit.ts writeAudit()` and the `notifications` table.
- security logs to `security_events` and writes admin block and unblock actions to `audit_log`, through writeAudit or an inline insert with the same shape.

### F10. Docs (spec §16, §17)

Handled by the later docs step, not by any workstream: `DATABASE_SCHEMA.md`, `DATA_DICTIONARY.md`, `API_DOCUMENTATION.md`, `DEVELOPMENT_PROGRESS.md`, `DEPLOYMENT_GUIDE.md`, `docs/SECURITY.md`, `docs/DUE_DILIGENCE_SPEC.md`, `docs/MONITORING.md` and `README.md`.

## 2. Workstreams and disjoint file ownership

Rules for all workstreams:

- A workstream may create or modify only the files listed for it. Any other file is read-only to it.
- `apps/web/package.json` and `package-lock.json` are owned by no workstream (integration step). No new dependencies are allowed. Scripts are run as `npx tsx --conditions=react-server --env-file=.env.local scripts/<x>.ts` or `node scripts/<x>.mjs`.
- All docs files belong to the docs step.
- New icons come straight from `@phosphor-icons/react/dist/ssr` (or `@phosphor-icons/react` in client components). Only crm edits `components/icons.tsx`.
- `e2e/helpers.ts` is owned by rbac. Other workstreams put their helpers in their own spec file or in `e2e/<ws>-helpers.ts`.
- Never kill :3000. Run `next build` only with `NEXT_DIST_DIR=.next-<ws>`.

### rbac

Paths are under `apps/web/`. "(new)" marks a file that does not exist yet.

**Core logic:**
- `src/lib/access.ts` (new), `src/lib/access.test.ts` (new)
- `src/app/projects/[slug]/page.tsx` (sole owner)
- `src/lib/projects.ts` (sole owner):
  - wrap getProject in `cache()`;
  - add the option `getProject(slug, { withNearby?: boolean })`;
  - no changes to mapPins, mapPoints or listProjects signatures.
- `src/lib/dd/queries.ts`:
  - add `getPublicProjectOverview(reraId)`;
  - extend `Module` with `{status:'locked'}` if needed.
- `src/lib/dd/*.test.ts` and `src/lib/dd/dd.integration.test.ts` (only where the type change requires it)

**Dossier components:**
- `src/components/dossier/locked.tsx` (new), `risk.tsx`, `primitives.tsx`, `modules.tsx`
- `src/components/dossier/DossierNav.tsx`: locked state, and remove backdrop-blur per C7

**Login and enquiry:**
- `src/app/login/actions.ts`, `page.tsx`, `LoginForm.tsx`, `MpinLoginForm.tsx`
- `src/app/actions/engagement.ts`, `engagement.test.ts`

**E2E specs:**
- `e2e/rbac-project-lock.spec.ts` (new)
- `e2e/vantique-maps.spec.ts`, `dossier-admin.spec.ts`, `admin-record-editor.spec.ts`, `mpin.spec.ts`, `helpers.ts`

**Not owned:**
- ProjectMap.tsx belongs to seo_perf.
- The DD file route, auth.ts and authz.ts belong to security.
- The admin layout and nav belong to crm.

Login role lookup: rbac must not edit `lib/auth.ts`. After `verifyLoginCode` succeeds, `login/actions.ts` runs its own `SELECT role FROM users WHERE email = ? AND is_active = 1` to decide the landing page.

### crm

Paths are under the repo root.

**Database:**
- `db/migrations/032_crm.sql` (new)
- `db/rollback/032_crm_down.sql` (new; it must not go in `db/migrations`, because the runner would apply it)

**Library:**
- `apps/web/src/lib/crm/` (new; all files): `pipeline.ts`, `pipeline.test.ts`, `buyers.ts`, `leads.ts`, `follow-ups.ts`, `visits.ts`, `negotiations.ts`, `closing.ts`, `metrics.ts`, `notifications.ts`, `scope.ts`, `leads.integration.test.ts`
- `apps/web/src/lib/audit.ts`, `audit.test.ts` (new)
- `apps/web/src/lib/enquiries.ts`, `enquiries.test.ts`, `lib/enquiry-schema.ts`, `lib/security.integration.test.ts` (the enquiry assertions)
- `apps/web/src/lib/jobs/kinds.ts`, `lib/jobs/store.ts` (only if adding `crm:notify`)

**Admin app:**
- `apps/web/src/app/contact/actions.ts`
- `apps/web/src/app/admin/layout.tsx` (sole owner), `admin/page.tsx`
- `apps/web/src/app/admin/enquiries/**` (alias, redirect)
- New route folders: `admin/leads/**`, `admin/buyers/**`, `admin/follow-ups/**`, `admin/site-visits/**`, `admin/negotiations/**`, `admin/closing/**`, `admin/agents/**`, `admin/reports/**`, `admin/notifications/**`
- `apps/web/src/app/admin/users/page.tsx` (ROLE_HELP)
- `apps/web/src/app/api/admin/crm/**` (new)

**Components:**
- `apps/web/src/components/admin/AdminNav.tsx` (sole owner), `components/admin/Page.tsx`, `components/admin/Stat.tsx`, `components/admin/TableFilters.tsx`
- `apps/web/src/components/crm/**` (new)
- `apps/web/src/components/icons.tsx`

**E2E specs:**
- `apps/web/e2e/crm.spec.ts` (new), `phase3-10-flows.spec.ts`, `qa-admin-regressions.spec.ts`, `content-pages.spec.ts` (only for contact form assertions)

### seo_perf

Paths are under `apps/web/`.

**SEO:**
- `src/app/layout.tsx` (sole owner; adds Organization and WebSite JSON-LD only)
- `src/app/robots.ts`, `src/app/sitemap.ts`, `src/app/llms.txt/route.ts` (new)
- `src/components/content/JsonLd.tsx`, `JsonLd.test.tsx` (new)
- `src/lib/seo/project-jsonld.ts`, `project-jsonld.test.ts` (new)
- `src/components/project/PublicFaq.tsx` (new)

**Performance:**
- `src/components/project/ProjectMap.tsx`
- `src/components/MapView.tsx`
- `src/components/explore/Explorer.tsx`, `ResultCard.tsx`, `CompareTray.tsx`
- `src/components/Collapsible.tsx`, `src/components/SiteHeader.tsx`
- `src/components/directory/DirectoryUI.tsx`, `src/app/developers/[slug]/page.tsx` (logo dimensions only)
- `scripts/perf/vitals.mjs` (new)

**E2E specs:**
- `e2e/seo.spec.ts` (new)

**Not owned:** `next.config.ts` belongs to security. If `next/image` needs `images.remotePatterns`, seo_perf asks the integration step, or uses `<img>` with `sizes`/`srcset` so the config does not change.

### security

**Database** (repo root):
- `db/migrations/033_security.sql` (new)
- `db/rollback/033_security_down.sql` (new)

**Gate and library** (under `apps/web/`):
- `src/proxy.ts` (new; sole owner)
- `src/lib/security/**` (new): `ip.ts`, `limiter.ts`, `blocklist.ts`, `events.ts`, `crawler.ts`, `risk.ts`, `admin.ts`, `*.test.ts`
- `src/lib/rate-limit.ts`, `src/lib/auth.ts`, `src/lib/auth-mpin.ts`, `src/lib/authz.ts`, `src/lib/env.ts` (and `env.test.ts` if it exists)
- `next.config.ts` (sole owner)

**API routes** (under `apps/web/`):
- `src/app/api/health/route.ts`
- `src/app/api/projects/map/route.ts`, `map/cards/route.ts`
- `src/app/api/geo/boundaries/route.ts`, `src/app/api/infra/route.ts`
- `src/app/api/admin/dd/files/[id]/route.ts`
- `src/app/admin/pipeline/export/route.ts` (event logging only)

**Admin page and scripts** (under `apps/web/`):
- `src/app/admin/security/**` (new)
- `scripts/security-cleanup.ts` (new)

**E2E specs:**
- `e2e/security.spec.ts` (new)

**Not owned:** AdminNav (contract C3).

## 3. Contracts between workstreams

### 3.1 Code contracts

**C1. `lib/access.ts` (rbac):**

```ts
import "server-only";
export function canSeeFullDossier(user: SessionUser | null): boolean; // hasRole(user,'agent')
export function homeForRole(role: Role): "/admin" | "/account";   // agent|editor|admin -> /admin
export function safeNext(raw: unknown): string | null;            // "/x..." only; rejects //, /\, schemes, CR/LF
export const PUBLIC_DOSSIER_MODULES: readonly string[];           // ["overview"] (+ header, key facts w/o location, rera card)
```

crm and security may import these and must not redefine them.

**C2. Agent landing.** Login sends agents to `/admin`. crm makes `/admin/page.tsx` render the agent dashboard for role agent and removes the redirect to `/admin/enquiries`.

**C3. Admin nav (crm owns).** crm adds these entries to AdminNav:
- `{ href:"/admin/security", label:"Security", admin:true }`, using a phosphor `ShieldWarning` icon, in the "Data & content" group.

security creates only `app/admin/security/**`, and its page calls `requireRole('admin')` itself. Nobody else edits `admin/layout.tsx`.

**C4. `lib/audit.ts` (crm):**

```ts
export async function writeAudit(conn: PoolConnection | null, actorId: number | null, action: string,
  entityType: string, entityId: string | number, diff?: { before?: unknown; after?: unknown }): Promise<void>; // redacts phone/email keys
```

- security may import it once it lands, or fall back to an inline `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json)` with the same shape.
- Action names: crm uses `crm.*`; security uses `security.block`, `security.unblock` and `security.allow`.

**C5. Client IP (security).** `lib/security/ip.ts`:

```ts
export function clientIpFromHeaders(h: Headers): string; // honours x-vp-client-ip set by proxy.ts; XFF only if TRUSTED_PROXY
```

- `lib/rate-limit.ts clientIp()` and `lib/auth.ts clientIpHash()` delegate to it.
- The existing exports `hit`, `clientIp` and `limitOrNull` keep their signatures, because engagement.ts, contact/actions.ts and the routes use them.
- `getCurrentUser` is wrapped in `cache()` with an unchanged signature.
- `verifyLoginCode` keeps its signature.

**C6. Proxy exemptions (security).** `src/proxy.ts` must:
- never limit or block `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/_next/static`, `/_next/image`, `/uploads`, `/brand`, the favicon, or the maplibre worker files;
- never auto-block verified Googlebot or Bingbot;
- weight prefetch requests at 0.2;
- give requests that carry a `vp_session` cookie a separate, finite page budget (5x the anonymous page and burst limits, policy `page_session`) instead of the anonymous one; API and form-post limits are unchanged. The session is not validated in the proxy, so the budget must stay finite: a forged cookie must not switch page limiting off. (Amended 2026-11-23 after review; the original wording exempted cookie holders entirely.)

**C7. Blur rule.** Fixed or sticky layers over the map use solid `bg-surface/95` and no `backdrop-blur`. rbac applies this to DossierNav and seo_perf to CompareTray and SiteHeader. AdminNav and SettingsForm are left as they are.

**C8. Project-page SEO helpers (seo_perf provides, rbac mounts).**

```ts
// src/lib/seo/project-jsonld.ts
export type PublicProjectFacts = { slug: string; name: string; reraIds: string[]; status: string | null;
  projectType: string | null; developer: string | null; taluka: string | null; district: string | null;
  originalCompletion: string | null; currentCompletion: string | null; registrationDate: string | null; updatedAt: string | null };
export function projectJsonLd(f: PublicProjectFacts, opts: { team: boolean; geo?: { lat: number; lng: number } | null;
  street?: string | null; postalCode?: string | null }): object[]; // Residence + BreadcrumbList + FAQPage + WebPage; geo/street only when team
export function publicFaq(f: PublicProjectFacts): { q: string; a: string }[];
// src/components/project/PublicFaq.tsx
export function PublicFaq({ facts }: { facts: PublicProjectFacts }): JSX.Element; // visible h2/h3 Q&A
```

- rbac builds `PublicProjectFacts` from public fields only, renders `<PublicFaq>` at the end of the main column for every role, and renders the JSON-LD with `<JsonLd>`.
- If seo_perf has not finished, rbac keeps the existing inline JSON-LD but drops `geo` and `streetAddress`/`postalCode` when `!team`.
- seo_perf also owns `generateMetadata` content through `export function projectMetadata(f: PublicProjectFacts, site: string): Metadata` in `lib/seo/project-jsonld.ts`. rbac calls it from page.tsx.

**C9. ProjectMap (seo_perf).** Props stay `{id,name,lat,lng,badge}`, and it becomes lazy internally. rbac renders it only when `team`.

**C10. Map API cap (security).** The route enforces the cap itself, for example with `features.slice(0, 2000)` or by requiring `view`/bbox when `slim!=1`. security does not edit `lib/projects.ts`. Before capping, security must grep the callers (`MapView.tsx` neighbour pins, `Explorer.tsx`, `lib/monitor/checks.ts`) and keep them working.

**C11. Headers (security in next.config.ts).**
- `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store` on `/admin/:path*`, `/account/:path*` and `/login`.
- `X-Robots-Tag: noindex` on `/api/:path*`.
- COOP `same-origin`, and CORP `same-site` except on `/uploads`.
- `X-Permitted-Cross-Domain-Policies: none`.
- `/llms.txt`, `/robots.txt` and `/sitemap.xml` must stay indexable and get no noindex.

**C12. Enquiry staff block.** rbac's engagement.ts rejects agent-and-above before calling `createEnquiry`. crm's `createEnquiry(input, ctx)` keeps its signature and return shape; new fields are optional in `ctx`, such as `ctx.leadSource`.

### 3.2 Tables and routes

**`032_crm.sql`** (crm; additive, `IF NOT EXISTS` throughout, re-runnable):

- `ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS` for these columns:
  - `buyer_id`
  - `stage ENUM('new_lead','contacted','follow_up','site_visit','negotiation','closing','won','lost','on_hold') NOT NULL DEFAULT 'new_lead'`
  - `stage_changed_at`
  - `priority ENUM('low','normal','high','urgent')`
  - `lead_source VARCHAR(40) DEFAULT 'website'`
  - `last_contact_at`, `next_follow_up_at`, `lost_reason`, `on_hold_until`, `created_by`, `deleted_at`
- Indexes on enquiries: `ix_enq_stage`, `ix_enq_assignee_stage`, `ix_enq_buyer`, `ix_enq_next_fu`, `ix_enq_source`, `ix_enq_deleted`.
- `enquiry_events ix_ee_enquiry_time`.
- Backfill rules:
  - stage from status: new→new_lead, contacted→contacted, qualified→follow_up, visit→site_visit, won→won, lost and spam→lost with lost_reason='spam';
  - lead_source='contact_form' where subject is not null;
  - one row in lead_stage_history per enquiry.
- `status` stays and is kept in sync from stage:
  - follow_up, negotiation and closing → qualified;
  - on_hold → contacted;
  - spam remains a status-only flag.
- New tables:
  - `buyers` (unique phone in E.164, soft delete, `CHECK (phone IS NOT NULL OR email IS NOT NULL)`)
  - `buyer_projects`, `lead_stage_history`, `lead_contacts`, `lead_follow_ups`, `site_visits`, `lead_negotiations` (append-only)
  - `lead_closings` (UNIQUE enquiry_id), `lead_closing_documents` (status only, never file contents or ID numbers)
  - `notifications` (UNIQUE user_id + dedupe_key)
- Rollback: `db/rollback/032_crm_down.sql` drops the new tables, columns, indexes and FKs and deletes the schema_migrations row. Its header says to run `npm run db:backup` first.

**`033_security.sql`** (security):

- `security_events`:
  - columns: id, created_at, category ENUM, severity ENUM, event, ip_hash CHAR(64), ip_prefix, user_id, route, ua, detail_json, request_id;
  - indexes: (created_at), (ip_hash, created_at), (category, created_at).
- `ip_blocks`:
  - columns: ip_or_cidr, ip_hash, kind ENUM('block','allow'), reason, source ENUM('manual','auto'), rule, created_by, created_at, expires_at, revoked_at, revoked_by;
  - index: (kind, expires_at).
- `security_settings`: k/v, holding the thresholds.
- Rollback: `db/rollback/033_security_down.sql` drops only these three tables.
- Apply order: 032, then 033. They are independent; neither references the other's tables.

**Routes:**

| Path | Owner | Purpose |
|---|---|---|
| `/admin` | crm | Admin dashboard; the agent dashboard for agents |
| `/admin/leads`, `/admin/buyers`, … | crm | CRM pages |
| `/api/admin/crm/metrics` | crm | GET, agent and above, scoped |
| `/api/admin/crm/leads` | crm | GET, agent and above, scoped |
| `/admin/security` | security | Admin only |
| `/llms.txt` | seo_perf | Public text file |

## 4. Acceptance checks per workstream

Common checks, run from `apps/web`:

- `npx tsc --noEmit`, `npx eslint <changed files>`, `npx vitest run <ws tests>`, then the full `npm test` at integration.
- E2E: `npx playwright test <spec>` (port 3100).
- Migrations: `npm run db:backup`, then `npm run db:migrate`. Run it twice; the second run is a no-op.

### rbac

1. `npx vitest run src/lib/access.test.ts`. safeNext rejects `//evil`, `/\evil`, `https://x`, `javascript:` and `%0d%0a`.
2. Anonymous leak check against a seeded project, with `SLUG=solitaire-b-p51700000197`:
   - Run `curl -s http://localhost:3100/projects/$SLUG > anon.html`.
   - Run `curl -s -H 'RSC: 1' http://localhost:3100/projects/$SLUG > anon.rsc`.
   - Both files must contain **none** of: `/api/admin/dd/files`, `"lat":`, `GeoCoordinates`, `data-project-address`, `Overall risk band`, `Data coverage`, `DIN`, `CTS`, `survey`, `m-land"` module content, `maplibre`, or the project's lat to 5 decimal places from the DB.
   - They must contain `MahaRERA`, the RERA id and `Locked` (one per locked nav item), plus `id="enquire"`.
3. As an agent (session cookie from the e2e helper), the full module set renders, and `id="enquire"` and the MobileEnquireBar are absent. Check the same as admin.
4. `submitEnquiry` called as an agent returns an error and inserts no row (`engagement.test.ts`).
5. Login: an OTP user lands on `/account`, an MPIN agent on `/admin`, and `?next=/projects/x` returns to that project. `?next=//evil.com` falls back to the role home.
6. `npx playwright test e2e/rbac-project-lock.spec.ts e2e/vantique-maps.spec.ts e2e/dossier-admin.spec.ts e2e/mpin.spec.ts`.

### crm

1. `npm run db:migrate` applies 032. A second run is a no-op. `SHOW COLUMNS FROM enquiries LIKE 'stage'` succeeds. The stage backfill count equals the enquiries count.
2. Rollback rehearsal on a scratch copy only (`vpapp_mmr_rbtest` restored from the backup). Never run it on the live database.
3. `npx vitest run src/lib/crm/pipeline.test.ts src/lib/audit.test.ts src/lib/enquiries.test.ts`.
4. The integration tests (opt-in env as in the existing ones) prove:
   - an agent cannot read or move another agent's lead (404 or error);
   - a concurrent move with a stale `expectedFrom` is rejected;
   - notification dedupe works;
   - a public `createEnquiry` creates or links a buyer and writes stage history.
5. `e2e/crm.spec.ts`:
   - board drag and the "Move to" select fallback both persist after a reload;
   - an agent sees only their own leads and no Agents, Reports or Users nav items;
   - `/admin/enquiries` redirects to `/admin/leads`.
6. `curl -s -o /dev/null -w '%{http_code}' http://localhost:3100/api/admin/crm/metrics` without a cookie returns 404 or 401.

### seo_perf

1. `npx vitest run src/components/content/JsonLd.test.tsx src/lib/seo/project-jsonld.test.ts`. A `</script>` payload produces no literal `</`. With `team:false` the output has no `geo`, `streetAddress` or `postalCode`.
2. `curl` checks:
   - `/robots.txt` disallows `/admin` and `/api/`, does not disallow `/projects`, `/areas` or `/builders`, allows `/llms.txt`, and includes the Sitemap line;
   - `/sitemap.xml` includes `/projects` and `/areas`;
   - `/llms.txt` returns 200 `text/plain` and contains no `admin`, `risk`, `dossier` or `crm`.
3. The `/` HTML contains Organization and WebSite JSON-LD that passes `JSON.parse`.
4. Perf: build and serve on a separate port:
   - `NEXT_DIST_DIR=.next-perf npx next build`
   - `NEXT_DIST_DIR=.next-perf npx next start -p 3200`
   - `node scripts/perf/vitals.mjs http://localhost:3200`

   Record LCP, CLS, long tasks and `/api/projects/map` requests during the DPR 1 → 2 → 1 zoom sweep, before and after. Targets:
   - no `/api/projects/map` refetch from zoom alone;
   - the anonymous project page loads no maplibre chunk;
   - the "First Load JS" for `/projects/[slug]` drops by roughly the maplibre size.
5. The explore and admin-pin e2e specs still pass.

### security

1. `npx vitest run src/lib/security`. Coverage:
   - IP: XFF is ignored without TRUSTED_PROXY; the rightmost untrusted entry is used with it.
   - Limiter: window boundary and burst.
   - Crawler: dns mocked; a fake Googlebot fails, a real one passes, and a timeout does not block.
   - Risk score thresholds.
   - Blocklist expiry and the allow-overrides-block rule.
2. `npm run db:migrate` applies 033 idempotently.
3. `curl` checks on :3100:
   - `curl -A 'Mozilla/5.0 (compatible; Googlebot/2.1)' /projects` returns 200, never 403.
   - 300 rapid requests to `/api/projects/map/cards?ids=…` produce 429s, a `security_events` row and, after the strikes, an auto `ip_blocks` row with expires_at set.
   - `/_next/static/*` and `/robots.txt` are never 429.
   - A spoofed `X-Forwarded-For` changes nothing without TRUSTED_PROXY.
   - `curl -I /admin` shows `X-Robots-Tag: noindex` and `Cache-Control: no-store`.
   - `curl /api/health` returns only `{status}`.
4. `/admin/security`: an admin can block and unblock (reason required), and a block that covers the admin's own IP is refused. An editor gets 404.
5. Map tiles, the MapLibre worker and the YouTube embed still load under COOP and CORP (`e2e/security.spec.ts` plus the existing explore spec).

## 5. Risks and owner approvals

### Risks

- **Parallel edits in one tree.** Ownership above is disjoint. Integration runs `tsc` once all workstreams finish. Contracts C5, C8 and C9 keep existing signatures so that partial completion still compiles.
- **SEO shrinkage on project pages** once modules lock for the public. PublicFaq and the area/developer pages mitigate it.
- **A Next 16 `proxy.ts` that queries MySQL on the hot path.** Use an in-memory block-list cache refreshed every 30 s, fail open, and add no database write per request.
- **Shared office or carrier IPs** being auto-blocked as false positives. Blocks are temporary and an allowlist exists.
- **Breakage from COOP/CORP**, for example the maplibre worker or embeds. Verify in e2e.
- **A misconfigured TRUSTED_PROXY** collapses every visitor into one bucket. The default mirrors the deployment guide, and a warning is logged.
- **The migration runner is not transactional.** All DDL must be idempotent. Back up before migrating.
- **e2e specs** that assumed public modules or the `/admin/enquiries` UI must be updated in the same workstream.
- **The live DB has 0 agents.** CRM agent flows need a seeded test agent, created in e2e only.

### Owner approvals needed

1. **Hero location on the project page:** taluka/district only (planned), or the full street address as before?
2. **Project-page title, description and breadcrumbs** keep taluka/district (planned). The JSON-LD drops geo and the street address for the public.
3. **Brochure PDFs** in the overview media: public (planned), or locked under "Documents & reports"?
4. **Editors' CRM access:** keep today's full enquiry access (planned, no regression), make it read-only, or remove it?
5. **Kanban transition rules:**
   - forward skips are allowed, and moving back one stage is allowed;
   - moves to lost or on_hold are allowed from any stage;
   - only admins reopen won or lost leads.
6. **Auto-assignment** (round-robin) of new public enquiries: planned off.
7. **Buyer de-duplication** by a unique normalised phone, which merges family members who share a number.
8. **Notifications** are in-app only until SMTP is configured. Is a Windows Task Scheduler job acceptable later?
9. **Production reverse proxy** (Apache mod_proxy or Nginx) and its address. This sets the TRUSTED_PROXY default.
10. **Auto-blocking at launch:** on, or log-only for the first week? Planned: log-only, then enabled.
11. **Retention:** keep security_events for 90 days. Purging expired sessions and auth_otps counts as non-business data, but needs confirmation because of the never-delete rule.
12. **AI crawlers** (GPTBot, ClaudeBot, PerplexityBot, Google-Extended, CCBot): allow (planned, for GEO/LLMO) or disallow?
13. **`/api/health`** detail moves behind admin access or a `HEALTH_TOKEN`. Does any external monitor parse the current JSON?
14. **HSTS preload.**

## 6. Addendum (owner request 2026-11-23): admin-controlled public access

The owner wants admins to choose what public visitors see on the project details page, per section and per field ("column"), instead of a hard-coded lock.

### F11. Configurable public-access policy

- **Policy model.** Every project-page section (header, overview, key facts, MahaRERA registration, each dossier module m-*) and each field within a section (e.g. key facts: address, coordinates/location, units, price, type, completion; registration: change history, promoter, dates) has a key in a registry `PUBLIC_ACCESS_REGISTRY` in `lib/access.ts`: `{ key, kind: 'section'|'field', section?, label, defaultPublic: boolean, lockable: boolean }`.
  - Defaults reproduce section 1/F1 exactly: public = header, overview, key facts minus location/address, MahaRERA registration; everything else locked.
  - `lockable:false` marks items that must always stay team-only whatever the setting (pending-review litigation/findings, manual-review list, internal review states, `/api/admin/dd/files` links). The admin UI shows them as fixed.
- **Storage.** Migration `034_public_access.sql` (rbac) + `db/rollback/034_public_access_down.sql`: table `public_access_rules` (id, project_id NULL = global, target_key VARCHAR(100), is_public TINYINT(1), updated_by, updated_at; UNIQUE (project_id, target_key) — use a generated column or sentinel 0 for global so the unique key works). No rows = defaults.
- **Resolution.** `getPublicAccess(projectId): Promise<PublicAccess>` → per-project override > global rule > registry default. In-memory cache (e.g. 60 s) invalidated on save. Staff (agent+) always see everything; the policy only governs public visitors.
- **Enforcement (security-critical).** Server-side only: page.tsx fetches and serializes only the sections/fields the resolved policy marks public. A locked field is never put into props, RSC payload, JSON-LD, metadata or the FAQ. Locked sections render `<LockedModule>`; locked fields render a small "Locked — sign in" placeholder. JSON-LD/FAQ/metadata helpers (C8) receive only already-filtered public facts; `geo`/street only when the corresponding field is public.
- **Admin UI.** `/admin/public-access` (admin only, `requireRole('admin')`): a table of sections, each expandable to its fields, with a Public/Locked toggle, the default shown, "reset to default", and a save with confirmation when unlocking a sensitive item (e.g. final recommendation, documents). Per-project overrides: a "Public access" panel on `/admin/projects/[id]` listing only overridden items plus "add override", with "inherit global" as the default state. Every change writes `audit_log` (`access.rule.set` / `access.rule.reset`, before/after).
- **Ownership.** rbac owns: `034` migration + rollback, `lib/access.ts` registry/resolver, `app/admin/public-access/**`, `components/admin/PublicAccess*.tsx` (new), the public-access panel added in `app/admin/projects/[id]/**`, and tests `lib/access.test.ts`, `e2e/public-access.spec.ts`.
- **Contract C13.** crm adds the AdminNav entry `{ href:"/admin/public-access", label:"Public access", admin:true }` (phosphor `LockKey`) in the "Data & content" group.
- **Acceptance.** (1) With no rules, the anonymous leak check of section 4/rbac passes unchanged. (2) Admin unlocks section m-land globally → anonymous page shows it; relocks → its strings vanish from HTML and RSC. (3) Admin locks field `facts.units` for one project only → that project's anonymous HTML/RSC lacks the unit count; another project still shows it. (4) Non-lockable items stay locked even if a row is forced in the DB. (5) Editor/agent get 404 on `/admin/public-access`. (6) Audit rows written.
