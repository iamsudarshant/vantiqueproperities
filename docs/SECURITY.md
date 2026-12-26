# Security

This file covers the security model of MMR Property Map (`apps/web`), the controls that are actually implemented, the known gaps, how to report a problem, and a checklist to complete before launch.

Last reviewed against the code on 2026-11-24 (production-ready pass: project-page access policy, CRM, global security gate; round 2: public lock on every surface, anonymous-only anti-scraping, auto-block on, image importer). If you change any of the files named here, update this document too.

## Reporting a vulnerability

Do **not** open a public GitHub issue for a security problem.

- Email **vantiqueproperties@gmail.com** with the subject "Security". Include what you found, how to reproduce it, and the impact you expect.
- If the repository is on GitHub, you can instead use **private vulnerability reporting** (Security tab → "Report a vulnerability") once the owner enables it.
- We aim to acknowledge within 3 working days. Please give us reasonable time to fix the problem before you disclose it.
- Do not access, change or delete other people's data. Do not run denial-of-service or automated volume tests against the live site.

## What we protect, and from whom

| Asset | Why it matters |
|---|---|
| Enquiry data: name, phone, email, message, UTM tags | Personal data under India's DPDP Act 2023. Visitors gave it for one purpose |
| User accounts and staff roles | Admin access can change public facts, publish media and read enquiries |
| Integrity of published facts | The product's value is that facts are sourced. Tampering would mislead buyers |
| Secrets: `AUTH_SECRET`, DB password, SMTP password, Anthropic key, S3 keys | Any one of them leads to account takeover, data access, spam or paid-API abuse |
| Availability and API spend | Scraping, spam and AI-cost abuse |

Threats considered: anonymous internet attackers (injection, XSS, brute-forcing sign-in, spam, scraping, AI prompt injection); a signed-in user trying to reach staff functions; a staff member exceeding their role; leaked secrets or backups; malicious uploaded files.

## Controls implemented

### Authentication (`src/lib/auth.ts`, `src/lib/crypto.ts`, `src/app/login/actions.ts`)

- **Passwordless email codes.** The code is 6 digits from `crypto.randomInt` and is valid for 10 minutes. Only a **keyed SHA-256 hash** (`sha256(AUTH_SECRET:code)`) is stored, never the code. Comparison is constant-time (`timingSafeEqual`).
- **Brute-force limits:**
  - at most 5 wrong attempts per code;
  - at most 5 codes per email per hour (stored in the database);
  - per IP: 10 code requests per hour and 30 verify attempts per 15 minutes (in memory).
- **Sessions.** A 32-byte random token is stored in an `httpOnly`, `SameSite=Lax` cookie, which is `Secure` in production and valid for 30 days. The database stores only its keyed hash. Signing out deletes the session row. Disabling a user deletes all their sessions.
- **No account enumeration** through the code-request messages for unknown addresses.
- IP addresses linked to sign-in codes, sessions and enquiries are stored only as keyed hashes.
- Rotating `AUTH_SECRET` invalidates all sessions and pending codes.

### MPIN sign-in (`src/lib/mpin.ts`, `src/lib/auth-mpin.ts`, `src/app/login/actions.ts`, `src/app/account/security/`)

Staff can sign in with an identifier (email, or mobile number in E.164 form) plus a 6-digit MPIN. The email-code flow stays available as a secondary option on `/login`.

- **Storage.** Only `scrypt$N$r$p$salt$hash` is stored in `users.mpin_hash` (Node `crypto.scrypt`, N=2^15, r=8, p=1, random 16-byte salt, 32-byte key). The parameters are stored with each hash, so they can be raised later; older hashes are re-hashed on the next successful sign-in. Comparison uses `timingSafeEqual`. The PIN and its hash are never logged, audited, returned or shown.
- **Mobile numbers** are normalised to E.164: a 10-digit Indian number (optionally with `0`, `91` or `+91`) becomes `+91XXXXXXXXXX`. `users.phone` is unique; `users.email` is nullable (a CHECK constraint requires at least one of the two). Screens that show an account fall back to the phone number when there is no email.
- **No enumeration.** Unknown identifier, wrong MPIN, locked account, disabled account and account without an MPIN all return the same message. The unknown-identifier path runs a dummy scrypt so the timing is similar.
- **Per-account lockout (atomic).** Each check first reserves an attempt with one conditional `UPDATE ... SET mpin_failed_count = mpin_failed_count + 1 WHERE ... mpin_failed_count < 5 AND not locked`, and only *then* compares. Parallel guesses can therefore never get more than 5 comparisons per lock window (covered by `src/lib/mpin.integration.test.ts`). After 5 failures the account is locked for 15 minutes; each repeat lockout doubles it (30, 60, ... minutes, capped at 24 hours). A successful sign-in resets the counters. The "current MPIN" check on the change form counts toward the same lockout.
- **Per-IP limits** (in memory): 20 MPIN sign-in attempts and 10 MPIN change attempts per 15 minutes.
- **Audit.** `auth.mpin_success`, `auth.mpin_failure` (with a reason: unknown identifier, wrong MPIN, locked, ...), `auth.mpin_lockout`, `auth.mpin_change`, `auth.mpin_change_failure`, `user.mpin_reset` and `user.mpin_set_cli` are written to `audit_log` with a keyed hash of the IP. The identifier typed for an unknown account is not recorded.
- **Sessions.** A successful MPIN sign-in creates the same session as the email-code flow (`createSession` in `src/lib/auth.ts`).
- **Changing the MPIN** (`/account/security`) needs the current MPIN, a new one and a confirmation. Weak PINs are refused: one digit repeated, ascending or descending runs (including wrap-around, e.g. 123456, 654321, 567890), repeated pairs or triples (121212, 123123), and the current PIN. All the user's other sessions are deleted.
- **Admin reset** (Admin -> Users -> Reset MPIN; admin only; not for your own account) sets a temporary MPIN that the admin types in, sets `must_change_mpin = 1`, clears the lock and signs the user out everywhere. Until the user changes it, `/account` and every `/admin` page redirect to `/account/security`.
- **Bootstrap** from the server: `MPIN_VALUE=<pin> npm run users:set-mpin -- --email <address> | --phone <number> --role admin`. The PIN is read only from that environment variable (set it for that single command), never from argv or a file, and is never printed. Phone numbers are masked in the output.

### Authorisation / RBAC (`src/lib/authz.ts`, every admin page and server action)

- Roles are ranked: `user` < `agent` < `editor` < `admin`. Each admin page calls `requireRole(...)`. A signed-in user without the role gets **404**, so admin URLs are not advertised; an anonymous visitor is redirected to the login page.
- Each server action calls `assertRole(...)` itself. It does not rely on the page having checked.
- Admin-only actions: import upload and publish, bulk location approval, user and role management. Admins cannot demote or disable themselves.
- Agents see only leads and buyers assigned to them and cannot reassign them. Every CRM write re-checks the role (`assertRole`) and then re-checks the lead's scope inside a transaction that locks the row (`SELECT … FOR UPDATE` in `src/lib/crm/scope.ts`). A lead outside the agent's scope is reported as not found.
- Kanban transitions are enforced on the server (`checkTransition`, `src/lib/crm/pipeline.ts`): forward moves, back one stage, Won/Lost/On hold from any stage, and only admins reopen Won or Lost. A move carries the stage the client last saw (`expectedFrom`); a stale move is rejected, so of two concurrent moves only one wins.
- Agents, editors and admins never see the enquiry form, and `submitEnquiry` refuses them before anything is stored.
- The admin-only pages Admin → Security and Admin → Public access call `requireRole('admin')`; editors and agents get 404. `/admin/agents` and `/admin/reports` are editor and above.
- Sign-in return-to paths go through `safeNext()` (`src/lib/access.ts`), which accepts only same-origin paths (no `//`, `/\`, schemes, backslashes, encoded slashes or control characters), so `?next=` cannot be used as an open redirect.
- `ADMIN_EMAILS` grants admin at sign-in. Keep that list short.
- Staff changes are written to `audit_log` with the actor, the action and a diff. Field edits also keep provenance (source, date, editor).

### Project-page access policy (`src/lib/access.ts`, `src/app/projects/[slug]/page.tsx`, migration 034)

- Public visitors (anonymous and signed-in buyers) see only what the resolved policy marks public: per-project override > global rule > registry default. Defaults: header, overview (media, brochures), key facts without address and location, and the MahaRERA registration card. The hero shows taluka and district, not the street address (owner decision 1). Every other module is locked.
- **Enforcement is server-side.** The page fetches only the data a public module needs; locked modules render a title and a sign-in link with no children, and locked fields render "Locked — sign in". Locked values are never in the HTML, the RSC payload, JSON-LD, metadata or the FAQ. The public JSON-LD has no `geo`, `streetAddress` or `postalCode` unless an admin has made the matching field public.
- Four `fixed.*` items (pending-review findings, the manual-review list, internal review states, links to source files) are team-only and ignore stored rules.
- Admins change the policy in Admin → Public access (global) or the project editor's "Public access" panel (per project). Unlocking a sensitive item needs a confirmation that the server action re-checks. Every change writes `access.rule.set` / `access.rule.reset` to `audit_log`; "reset" stores NULL and never deletes the row.
- The policy is cached for 60 s per process (on `globalThis`, so every route bundle shares it) and invalidated on save. If the table is missing, the locked defaults apply.
- **Scope (owner decision 1 of 2026-11-24):** the same policy and keys now govern **every** page and API that shows project data: `/api/projects`, `/api/projects/map` (slim and full), `/api/projects/map/cards`, `/api/projects/facets`, `/api/search/suggest`, the home page data, `/projects`, `/areas/...`, `/developers` and `/developers/[slug]`, `/builders/[slug]`, `/compare`, `/account` and `lib/assistant.ts`. Locked values are never computed or sent (JSON `null`, pages "Locked"). New keys `lists` (fixed public) and `lists.mapPins` (pins and card coordinates, lockable, public by default). Staff JSON responses are `Cache-Control: private, no-store`. Limits and filter rules are in "Round 2 review fixes" below.

### Global security gate and anti-scraping (`src/proxy.ts`, `src/lib/security/*`, migration 033)

- **Gate.** `src/proxy.ts` (Next 16 proxy, Node runtime) runs `gate()` for every request except static assets and crawler files. Order: exempt path → resolve IP → block/allow list → crawler verification → per-IP limits → risk signals. It never queries MySQL on the request path: the block list and thresholds are in-memory copies refreshed every 30 s / 60 s, and events are written in batches. Any internal error passes the request (fail-open).
- **Never limited or blocked:** `/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/_next/*`, `/uploads/*`, `/brand/*`, `/vendor/*` (MapLibre worker), favicons, `/api/health`.
- **Client IP** (`src/lib/security/ip.ts`): resolved once in the proxy and forwarded in an HMAC-signed `x-vp-client-ip` header that clients cannot forge. See known gap 2 for the `TRUSTED_PROXY` rules.
- **Limits** (sliding window, in memory, `src/lib/security/limiter.ts`; admin-editable in Admin → Security) apply to visitors **without a validated session** only (2026-11-24, see "Round 2" below): pages 120/min with a 40-per-10 s burst; all `/api/*` 300/min; form posts and server actions 60/min; verified Googlebot/Bingbot 600/min. Prefetches and client-side router fetches weigh 0.2. Over the limit: 429 with `Retry-After`. Signed-in visitors (any role) are not limited by the gate; route-level limits (sign-in, OTP, MPIN, card ids) still apply to everyone.
- **Crawlers** (`src/lib/security/crawler.ts`): a request claiming Googlebot or Bingbot is verified by reverse plus forward DNS in the background and cached. A DNS timeout counts as unknown, never fake. Verified crawlers are never auto-blocked; a fake claim is a risk signal.
- **Risk score** (`src/lib/security/risk.ts`), explainable and weighted: rate-limit strikes up to 80, card-id enumeration 30, fake crawler 40, scanner probe paths 15 each (max 45), sign-in failures 5 each (max 30), automation user agent 15, missing user agent 10, client-written multi-hop X-Forwarded-For 10. Threshold `risk_block_score` (80).
- **Auto-block** (`src/lib/security/enforce.ts`): **ON** since migration 036 (owner decision 2026-11-24). At the threshold an anonymous address gets a 30-minute `ip_blocks` row (`auto_block_minutes`) plus a `security_block_incidents` row; on expiry access returns by itself, and a repeat of the behaviour is blocked again for another 30 minutes. Signed-in sessions, loopback, unknown, allowlisted and verified-crawler addresses are never auto-blocked. Details in "Round 2" below.
- **Block list** (`src/lib/security/blocklist.ts`): allow beats block; expiry is checked on every lookup. Blocked IPs get 403 with a reference id.
- **Security events** (`src/lib/security/events.ts`, table `security_events`): rate limits, sign-in and MPIN failures/lockouts/successes, authorisation denials of signed-in users, bot signals, blocks, exports and admin actions. Only a keyed IP hash and a coarse prefix are stored, never the raw IP; secret and personal keys are redacted and CR/LF stripped; each event is deduplicated to once a minute per event, IP hash and route with a suppressed count. Retention 90 days with `npm run security:cleanup` (dry run unless `-- --apply`).
- **Admin → Security** (`src/app/admin/security/`, admin only): 24 h stats, "Blocked visitors" (automatic blocks grouped per offender with full incident history; unblock now / block permanently / allowlist), repeated offenders, block/allow with a required reason and confirmation, revoke (never deletes), thresholds, service health and an event log filterable by category, severity, text or exact IP (matched by hash). A block covering the admin's own IP, loopback, or a range broader than /16 (IPv4) or /32 (IPv6) is refused. All changes are written to `audit_log` (`security.block`, `security.allow`, `security.unblock`, `security.settings`).
- **Hardened routes:** `/api/health` returns only `{status}` to anonymous callers (detail for admins or `Authorization: Bearer <HEALTH_TOKEN>`, 24+ chars); `/api/projects/map` caps an unbounded non-slim request at 100 features for the public and 1000 for staff (`X-Result-Capped`); `/api/projects` serves the public at most page 50 (`PUBLIC_API_MAX_PAGE`, deeper pages `items: []` + `X-Result-Capped: 1`); staff JSON responses are `Cache-Control: private, no-store`; `/api/projects/map/cards` 240/min plus 1500 card ids per 10 min per IP (`bot.enumeration` event); `/api/geo/boundaries` 30/min; `/api/infra` 60/min; `/api/admin/dd/files/:id` per-user 120/min and 1500/h with a `dd.file_view` audit row; the pipeline export logs an export event.

### CRM data (`src/lib/crm/*`, `src/lib/audit.ts`, migration 032)

- Buyers are deduplicated by a unique E.164 phone. A **public** enquiry links to a matching buyer but never changes that buyer's fields or un-archives them, so someone who knows a buyer's phone number cannot plant their own email on the profile. Staff-created leads may fill a missing email or restore an archived buyer, and that writes `crm.buyer.restore`.
- `writeAudit()` redacts phone, email, WhatsApp and mobile keys at any depth before writing `audit_log`.
- Closing documents hold a status only. Closing and document notes that look like a PAN or Aadhaar number are refused.
- Notifications are in-app only (owner decision 8) and contain lead numbers and first names, not contact details.
- `/api/admin/crm/*` return 404 without a staff session and are scoped like the pages.

### HTTP security headers (`next.config.ts`)

- **Content-Security-Policy** on every route:
  - `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`;
  - frames allowed only from `www.youtube-nocookie.com`;
  - images and connections allowed only to self, the map tile origins and the configured S3 public origin.
- **HSTS** (`max-age=31536000; includeSubDomains`) in production builds. No `preload` (owner decision 14).
- `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-site` (`cross-origin` on `/uploads/*`), `X-Permitted-Cross-Domain-Policies: none`.
- `/admin/*`, `/account/*` and `/login`: `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store` (also set by the proxy). `/api/*`: `X-Robots-Tag: noindex`. `/robots.txt`, `/sitemap.xml` and `/llms.txt` stay indexable.
- Every response carries an `X-Request-Id`, which also appears in `security_events`.
- `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, and a `Permissions-Policy` that disables camera and microphone.
- The `X-Powered-By` header is disabled.
- `/uploads/*` is served with its own CSP: `default-src 'none'; sandbox`. An uploaded file cannot run script even if opened directly.

### Uploads (`src/lib/media.ts`, `src/lib/admin-projects.ts`, `src/lib/storage.ts`)

- Only editors and admins can upload.
- The file type is decided from the **file's magic bytes**, not from its name or the browser's MIME type. Only JPEG, PNG, WebP and PDF are accepted, so SVG and HTML are rejected. The limit is 10 MB.
- The storage key is generated by the server from the project ID and the file's SHA-256 hash. User input never forms a path, and keys are checked against a strict character pattern with no `..`.
- Video is accepted only as a YouTube URL. It is reduced to an 11-character video ID and embedded via `youtube-nocookie.com`.
- Media with rights `unknown` or `link_only` is never public. This is enforced by a generated database column (`is_public`), not just by the UI.
- Registry CSV import: admin only, `.csv` only, 25 MB limit. It uses `csv-parse` v7; a regression test covers `__proto__`/`constructor` headers.

### Database access (`src/lib/db.ts`)

- All values go through `mysql2` placeholders (`?`). The few SQL fragments built in code come from fixed lists: the editable field names, status lists, sort orders and QA flag names. They never come from user text.
- Multi-statement queries are not enabled.
- Inputs are validated with Zod: filters, enquiry form, assistant body and login form.
- The production guide uses a DML-only database user for the app (`SELECT, INSERT, UPDATE, DELETE`) and a separate user for migrations ([DEPLOYMENT_GUIDE.md](../DEPLOYMENT_GUIDE.md)).

### Abuse limits (`src/lib/rate-limit.ts`)

| Endpoint | Limit (per IP unless stated) |
|---|---|
| Sign-in code request / verify | 10 per hour / 30 per 15 minutes |
| MPIN sign-in / MPIN change | 20 per 15 minutes / 10 per 15 minutes (plus the per-account lockout) |
| Enquiry form | 5 per 10 minutes, plus a honeypot field and a required consent box |
| AI assistant | 15 per hour anonymous; 60 per hour per signed-in user |
| Map, project list and search-suggestion APIs | 120 / 120 / 240 per minute |
| Map cards API | 240 per minute, plus 1500 card ids per 10 minutes (signed-out visitors) |
| Facets / boundaries / infra APIs | 240 / 30 / 60 per minute |
| CRM JSON APIs | 120 per minute (staff only) |
| Source-file viewer | 120 per minute and 1500 per hour, per user |
| Public list depth | 50 pages on every list page and `/api/projects` (public visitors) |
| Public map | 100 full cards per request; slim pins need `view`, at most 1000 per request (public visitors) |
| Daily card budget | 3000 cards per address (anonymous) / 6000 per account (role `user`); staff none |
| Global gate (all non-static requests) | Signed-out visitors only: pages 120/min (burst 40/10 s), API 300/min, posts 60/min, verified crawlers 600/min |

"Per IP" means per `ipKey()`: the IPv4 address or the IPv6 /64.

`RATE_LIMIT_MULTIPLIER` raises all limits **for tests only** (E2E uses 50). It must not be set in production. The route-level limits use `src/lib/rate-limit.ts`; the gate uses `src/lib/security/limiter.ts`. Both are in memory on one host.

### Personal data (DPDP Act 2023)

- **Collected:** enquiries (name, phone and/or email, optional budget, time and message, UTM tags, referrer, page URL, a keyed hash of the IP) and accounts (email, role, last login, saved projects and searches, session user-agent).
- **Consent:** the enquiry form requires an explicit consent tick, and the time of consent is included in the notification email. Purpose: to reply about that enquiry.
- **Who sees it:** contact details are shown only in the CRM (Admin → Leads and Buyers), to staff (agents see only their assigned ones), in the CRM JSON APIs (same scope), and in the notification email to `ENQUIRY_NOTIFY_TO`. Buyer records (032) add optional WhatsApp number, preferences, purpose and funding; contact attempts, follow-ups, visits, offers and closing status are kept as history.
- **Not sent to the AI model.** See the next section.
- **Backups contain personal data.** `backups/` is git-ignored. Store backups encrypted and off the app server, with restricted access.

### AI data boundary (`src/lib/assistant.ts`, `src/app/api/assistant/route.ts`)

- The model can call only five **read-only** tools: search projects, get one project, area stats, find a developer, list areas. They query **published** project, area and developer data only.
- No tool reads users, enquiries, sessions or the audit log. An integration test checks that tool output contains no personal data.
- Only the visitor's question and the last 8 turns of that conversation are sent to Anthropic. A conversation can be resumed only by its owner; anonymous conversations are tied to their ID.
- The system prompt tells the model to answer only from tool results, to treat user text as questions rather than instructions, and not to reveal its instructions. Model refusals return a fixed message.
- The assistant is off unless `ANTHROPIC_API_KEY` is set. Questions, answers, token counts and the model name are stored in `ai_conversations` / `ai_messages`, with the user ID if the visitor is signed in.

### Secrets handling

- Secrets come only from environment variables (`.env.local` or the host's settings). `.env` and `.env.*` are git-ignored, except `.env.example`, which has no values.
- `src/lib/env.ts` validates required settings at start-up: `DATABASE_URL` must be `mysql://…` and `AUTH_SECRET` at least 32 characters. Modules that read secrets are marked `server-only`, so they cannot be bundled into browser code.
- `/api/health` reports whether SMTP and AI are configured, never their values.
- Test-only switches (`MAIL_TRANSPORT=console`, `RATE_LIMIT_MULTIPLIER`) are documented as forbidden in production. Console mail is honoured in a production build only when the database name ends in `_test`.
- CI uses throwaway values, and the workflow token is read-only (`permissions: contents: read`).
- Dependabot opens weekly update PRs. CI runs `npm audit --omit=dev --audit-level=high`.

## Round 2 (2026-11-24): signed-in exemption, TRUSTED_PROXY, auto-block

Owner decisions 2 and 3 of 2026-11-24. Files: `src/proxy.ts`, `src/lib/security/{session,ip,gate,enforce,risk,incidents,settings,admin}.ts`, `src/app/admin/security/*`, migration `036_security_blocks.sql` (rollback `db/rollback/036_security_blocks_down.sql`).

### Anti-scraping applies to visitors who are not signed in

- **Validated sessions only.** The proxy checks the `vp_session` cookie against the `sessions` table with the same rule as `getCurrentUser()`: a live, unexpired row for an active user (`src/lib/security/session.ts`). A forged, expired or revoked cookie counts as anonymous. The 5x "session budget" from round 1 is gone.
- **Exempt when signed in (any role, including `user`):** gate page, API and form-post limits, crawler checks, risk scoring and automatic blocks. Manual blocks still apply to everyone.
- **Still applied to everyone:** route-level limits, which run before or without a session. These cover sign-in, OTP requests and checks, MPIN attempts and lockout, the card-id budget, and the DD file view budget.
- **Sign-in during an auto-block.** An automatically blocked address can still open `/login`, so a real customer on a shared mobile or office network can sign in, and is then exempt. A manual block also covers `/login`.
- **Cost bounds.** These keep the session check from turning into a database load:
  - a cookie that is not token-shaped is rejected without a query;
  - results are cached for 60 s per token hash;
  - concurrent checks of one token share a single query;
  - each IP gets 30 cache misses per minute, and at most 50 checks run at once;
  - each query has a 750 ms timeout, and an error counts as anonymous.

  A random-cookie flood therefore cannot load MySQL, and a slow database never makes a visitor "signed in".
- **Downstream marker.** The proxy forwards `x-vp-session`: an HMAC with the per-process key, bound to the request id. `requestContext().validatedSession` and `noteSignal()` use it, so route handlers never auto-block a signed-in request. A client-sent `x-vp-session` header is always removed.
- **Residual: sign-out.** After sign-out or session revocation the exemption can last up to 60 s.

### TRUSTED_PROXY

`TRUSTED_PROXY` is a comma or space separated list of IPs, CIDRs and presets.

| Preset | Trusts | Use for |
|---|---|---|
| `loopback` | `127.0.0.0/8`, `::1` | A reverse proxy on the same host (Apache/XAMPP, nginx, IIS, Caddy) in front of `next start` |
| `private` | `10/8`, `172.16/12`, `192.168/16`, `fc00::/7` | A load balancer or container network |
| `cloudflare` | Cloudflare's published edge ranges (`CLOUDFLARE_RANGES` in `ip.ts`) | Cloudflare in front. **CF-Connecting-IP** (and `CF-IPCountry`) is honoured only when the nearest hop, i.e. the right-most X-Forwarded-For entry written by your own proxy, is a Cloudflare address. A forged CF header sent straight to the origin is ignored |
| `vercel` | Vercel's own `X-Vercel-Forwarded-For` / `X-Real-IP` (and `X-Vercel-IP-Country`) | Vercel. Applied automatically when `VERCEL=1` and `TRUSTED_PROXY` is unset |

How the client IP is chosen:
- X-Forwarded-For is parsed **right-most-untrusted**: it is walked from the right, trusted hops are skipped, and the first untrusted entry is the client. Entries a client writes on the left are never used.
- Unset (direct origin): only the last entry is used. Production logs `[security] TRUSTED_PROXY is not set in production` once at startup, and Admin → Security shows the same warning.
- Invalid entries are ignored with a warning.
- **Country** is stored only from those edge headers, never from a geo lookup.

Recommended settings. In every case the app listens on loopback only (`next start -H 127.0.0.1 -p 3000`) and the app port is firewalled.

| Deployment | Proxy configuration | `TRUSTED_PROXY` |
|---|---|---|
| **Apache / XAMPP** reverse proxy (mod_proxy, mod_proxy_http, mod_headers) | `ProxyPreserveHost On`<br>`ProxyPass / http://127.0.0.1:3000/`<br>`ProxyPassReverse / http://127.0.0.1:3000/`<br>`RequestHeader set X-Forwarded-Proto "https"`<br>`RequestHeader unset X-Real-IP`<br>mod_proxy appends the socket peer to X-Forwarded-For. | `loopback` |
| **nginx** | `proxy_set_header X-Forwarded-For $remote_addr;` (overwrite) or `$proxy_add_x_forwarded_for` (append; also fine)<br>`proxy_set_header X-Real-IP $remote_addr;`<br>`proxy_set_header X-Forwarded-Proto $scheme;` | `loopback` |
| **Cloudflare → Apache/nginx → app** | As above, with append (`$proxy_add_x_forwarded_for` / Apache default) and **no** `mod_remoteip` / `real_ip` rewrite. Firewall 80/443 to Cloudflare's ranges. | `loopback,cloudflare` |
| Cloudflare → nginx with `real_ip_header CF-Connecting-IP` + `set_real_ip_from <CF ranges>` | nginx already restores the client into `$remote_addr`; send `X-Forwarded-For $remote_addr`. | `loopback` |
| **Vercel** | Nothing to configure. Note that the limiter and risk state are per serverless instance there (gap 1), so add the Vercel Firewall. | `vercel` (or unset) |

Check after deploying: Admin → Security → Service health → "Your address (as the app sees it)" must be your public IP, not `127.0.0.1` or the proxy's address.

### Auto-block: 30 minutes, then again on a repeat offence

**Defaults (migration 036, additive).** These rows are added or changed:
- `auto_block_enabled = 1`. It changes only while the row still holds the untouched 033 default, so an admin's explicit choice is kept.
- `auto_block_minutes = 30` (adjustable from 1 to 1440).
- `auto_block_loopback = 0`.

The 033 escalation keys `block_base_minutes` and `block_max_minutes` stay in the table but are no longer read.

**Lifecycle.** When an anonymous address reaches `risk_block_score` (80), the app does the following:
1. It writes an `ip_blocks` row (`source = 'auto'`) that expires after 30 minutes and applies it in-process at once.
2. It writes a `security_block_incidents` row. The incident records:
   - IP, network (/24 or /48), how the IP was resolved, and the country (edge header only);
   - user agents with counts, plus a UA fingerprint (sha256 of the version-stripped UA);
   - paths with counts (up to 40, then "(other paths)"), request count and window, first and last seen;
   - rule, reasons and risk score;
   - block start and expiry, and the repeat number (1, 2, …).
3. It resets that address's in-memory signals.

When the block expires, access returns with no action needed. Only a fresh repeat of the behaviour reaches the threshold again, which creates a new 30-minute block and the next repeat number.

**Never auto-blocked:** validated sessions, verified Googlebot/Bingbot, allowlisted addresses, unknown addresses, and loopback. Loopback can be blocked only when the test-only `auto_block_loopback = 1` and the server is not a production build, or is the E2E server (`E2E_SERVER_MODE`). The admin form never shows that switch.

**Admin → Security → Blocked visitors** (90 days):
- **Rows:** one row per offender, showing IP and network, status (blocked with minutes left / blocked permanently / allowlisted / not blocked), total blocks, a "repeat offender" marker, last offence, rules and maximum score, and how many other offenders share its /24 or its UA fingerprint.
- **Grouping:** "By network (/24)" and "By user agent" views.
- **History:** an expandable incident history with every detail above.
- **Actions** (reason and confirmation required):
  - **Unblock now** revokes the address's active blocks and clears its signals.
  - **Block permanently** adds a manual block with no expiry.
  - **Mark as allowed** adds an allowlist entry and revokes active blocks.

Each action writes the usual `security.block` / `security.allow` / `security.unblock` audit rows plus a `security.offender_<action>` summary row. Nothing is deleted. Incidents keep the raw IP, as `ip_blocks` does, so an admin can act on it; `security_events` still stores only the keyed hash.

### Round 2 review fixes (2026-11-24)

These came from the code review of round 2 and were made the same day. After these fixes, `public-access-surfaces`, `maps-search`, `security`, `directory`, `rbac-project-lock` and `public-access` passed on desktop + mobile (78 passed, 6 skipped, 0 failed; docs step, [PRODUCTION_READY_REPORT.md](PRODUCTION_READY_REPORT.md) §I.4).

**Public lock on every list surface** (owner decision 1). One policy, the same registry keys (`src/lib/access.ts`), no second policy:
- **Page depth.** Public visitors (anonymous and role `user`) can open at most `PUBLIC_MAX_PAGE` (50) pages of any list: `/api/projects`, `/projects`, `/areas/...`, `/developers/...` (entity and brand), `/builders/...`. Past it the page shows a short notice and no cards (`src/lib/public-list.ts`, `ListLimitNotice`). Staff are never capped.
- **Daily card budget** (`src/lib/security/card-budget.ts`). Every list card sent to a public visitor counts (a map popup card counts a quarter). Anonymous: 3,000 per day per address (IPv6: per /64); past it the visitor sees "come back later", and the event `bot.card_budget` counts as enumeration plus a strike for the risk score. This stops a scraper from splitting the data set into many filtered queries and walking each one.
- **Map.** Full popup cards: at most 100 per request for public visitors **whatever** `bbox`/`view` is sent (a 4-degree view covers the whole MMR). Slim pins: public requests must send `view`; at most 1,000 pins per request (`X-Result-Capped: 1`), and the map fills in on zoom. Pins themselves (name, developer, status, coordinates) are public by owner decision (`lists.mapPins`).
- **Filters that reveal locked values are dropped.** With `header.address` locked (default): the `locality` (= PIN code) and `village` filters, the Locality / Village facet options, and street address / PIN code matching in both text searches (`/` and `/projects`). With `facts.type` locked: the `type` filter. A per-project override that locks units, completion, type, registration date, pin or address excludes that project from the matching filter, and that sort treats its value as unknown.
- **Residual.** The default "relevance" order still uses the completion date when completion is locked GLOBALLY (only per-project locks are neutralised in the order).

**Customers (role `user`) and the whole data set** (decisions 1 and 2 pull in opposite directions). A validated session stays exempt from IP-based limits and auto-blocks (decision 2), but each customer account has its own daily budget of 6,000 cards. Past it: the "come back later" notice, a high-severity `bot.card_budget_user` event, and one e-mail per account per day to `ADMIN_EMAILS`. A throwaway sign-up therefore no longer removes every volume control. **Owner to confirm:** whether 6,000 cards per day (about 250 list pages) is the right ceiling for a real buyer, and whether repeat offenders should be deactivated automatically (today: manual, Admin → Users).

**Keys.** Every anti-scraping counter (gate limits, route limits, form limits, the session-check budget, risk signals, card budgets) and every automatic block is keyed by `ipKey()`: the address for IPv4, the **/64** for IPv6. An IPv6 client usually controls a whole /64 and could otherwise use a fresh address per request. The auto-block row is written as the /64 CIDR; incidents and logs keep the full address.

**Auto-block safeguards.**
- **Direct origin = no auto-blocks.** In production with `TRUSTED_PROXY` unset, the client chooses its own X-Forwarded-For value, so it could get any address blocked (a customer's office, your IP, a real Googlebot). Auto-blocking is therefore refused there ("would block" is logged instead), the startup log says so, and Admin → Security shows "Auto-blocking: disabled until TRUSTED_PROXY is set". **Set `TRUSTED_PROXY` before launch** (table above).
- An address DNS-verified as Googlebot/Bingbot in the last 24 h is never auto-blocked, even on a request that does not claim to be a crawler.
- **Shared addresses (carrier-grade NAT).** When an address shows 6 or more User-Agent families in its recent activity, it is not blocked: one abusive phone would lock out every Jio/Airtel subscriber behind it. The per-address rate limits still apply, and a "shared address (rate-limited, not blocked)" incident is recorded. Admin → Security marks such offenders "Shared address" and shows how many user-agent families each one used.
- **Flood bounds.** At most 8 active automatic blocks per /24 (IPv6 /48); the next one becomes a single 30-minute block of that network. At most 30 new automatic blocks per process per minute; beyond that only "would block" is logged. The in-memory block list loads manual rules and automatic blocks separately (5,000 each), so automatic blocks can never push a manual or permanent block out. Single addresses are looked up in a Map, so a long list costs nothing per request.
- **Retention.** Automatic blocks and incidents are kept (the never-delete rule). `npm run security:cleanup` reports their volume but does not archive them; archiving needs the owner's approval.

**Sessions.** Revoking a user's other sessions (MPIN change, admin MPIN reset) or deactivating a user now ends those tokens' anti-scraping exemption in this process at once. Other processes (a multi-instance deployment) keep a cached result for up to 60 s.

### COOP (re-checked 2026-11-24)

Setup:
- Production build on :3300, Playwright Chromium.
- 5 fresh contexts per cell; each does a first navigation.
- The document's COOP header is rewritten by route interception, applied the same way to every variant.

Median FCP:

| | `same-origin` | `same-origin-allow-popups` | no COOP |
|---|---|---|---|
| Headed, `/` | 368 ms | 480 ms | 460 ms |
| Headed, `/projects` | 524 ms | 452 ms | 452 ms |
| Headless, `/` | 6,704 ms | 4,792 ms | 344 ms |
| Headless, `/projects` | 6,532 ms | 5,264 ms | 400 ms |

TTFB was 160–240 ms in every cell.

- The stall reproduces only in **headless** Chromium, and `same-origin-allow-popups` does not avoid it there.
- In a headed browser all three variants are within run-to-run noise.
- **COOP stays `same-origin`**; `next.config.ts` is unchanged.
- Lab measurements should run headed, or headless with `--disable-features=CrossOriginOpenerPolicy` (`scripts/perf/vitals.mjs --no-coop`).

## Known gaps and limitations

These are real and not yet addressed:

1. **The rate limiter is in memory and per process.** It resets on restart and is not shared between instances. That is acceptable for the single PM2 instance in `ecosystem.config.cjs`. Before running several instances or on Vercel, move it to a shared store (MySQL or Redis).
2. **Client IP and `TRUSTED_PROXY`.** `src/lib/security/ip.ts` resolves the client IP once per request in `src/proxy.ts` and forwards it to route handlers in an HMAC-signed `x-vp-client-ip` header. With `TRUSTED_PROXY` unset (the default, no proxy assumed) only the **last** X-Forwarded-For entry is used, so prepended fake entries are ignored. Residual risk: `next start` writes the socket address into X-Forwarded-For only when the client sent none, so a client talking to port 3000 directly can still pick its own single value. Production must run behind a reverse proxy that **overwrites** the header (`proxy_set_header X-Forwarded-For $remote_addr;`), with port 3000 firewalled and `TRUSTED_PROXY` set to the proxy address (e.g. `127.0.0.1,::1`); X-Forwarded-For is then walked from the right, skipping trusted entries.
   - (Resolved 2026-11-24) The `vp_session` cookie is now validated in the proxy against the sessions table (cached 60 s, budgeted per IP); a forged cookie gets nothing. See "Round 2".
   - In production with `TRUSTED_PROXY` unset the app logs a startup warning (and Admin → Security shows it); treat setting it as a blocking deployment step. Presets and per-deployment values: "Round 2".
   - Auto-blocking is **ON** since migration 036 (30-minute blocks), but in production it is refused while `TRUSTED_PROXY` is unset (only "would block" is logged), because a direct client could otherwise get any address blocked. Without `TRUSTED_PROXY` behind a proxy, a direct client can also rotate its single X-Forwarded-For value to dodge the per-IP limits.
   - `security_events` retention is 90 days: `npm run security:cleanup` is a dry run; add `-- --apply` to delete old events. It never touches sessions, auth_otps, ip_blocks or audit_log.
3. **The CSP allows `'unsafe-inline'` scripts**, which Next.js needs for its inline bootstrap. A nonce-based CSP would be stronger.
4. **(Resolved) Agents updating enquiries outside their assignment.** The legacy `updateEnquiry` and its form were removed; every lead change goes through `src/lib/crm/leads.ts`, which locks the lead in the actor's scope (agents see only their assigned leads), applies the Kanban transition rules and writes `audit_log`.
5. **No retention or deletion tooling.** There is no automatic purge of old enquiries, expired sign-in codes or expired sessions, and no self-service account deletion. DPDP requires that personal data is erased once its purpose is served, and on request. Until tooling exists, handle requests manually and record them.
6. **No privacy notice page yet.** DPDP requires a notice at the point of collection, describing the purpose and how to withdraw consent or ask for erasure. The enquiry form has a one-line statement only.
7. **No login alerting or 2FA for staff.** Staff security depends on the security of their email account. Staff should use email with 2-step verification.
8. **The keyed hashes are plain `sha256(secret:value)`, not HMAC.** That is acceptable for this use. Note that anyone holding both a database copy and `AUTH_SECRET` could brute-force the IP hashes.
9. **The database connection does not force TLS.** On a single server MySQL is reached over localhost. With a managed or remote database, enable TLS in the connection.
10. **An MPIN is a weak secret.** There are only 10^6 six-digit PINs. Online guessing is limited by the lockout (at most 5 guesses per lock window, with escalating locks). But anyone who obtains a copy of the `users` table can brute-force a hash offline in hours on ordinary hardware, faster with GPUs; scrypt only slows this down. Protect database backups accordingly. A server-side pepper, or moving staff to a password or passkey plus a second factor, would remove this risk.
11. **MPIN sign-in has no second factor**, and the lockout can be triggered deliberately. Anyone who knows an admin's mobile number or email and their MPIN can sign in. Someone who knows only the identifier can keep the account's MPIN sign-in locked (denial of service); the email-code sign-in stays available as a fallback. Admins should change an MPIN they were given soon, and never reuse a bank or phone PIN.
12. **The AI conversation history check:** an anonymous conversation (no user ID) can be continued by anyone who knows its numeric ID. The content is only questions about public data, but the IDs are sequential. (As of 2026-11-24 there is no `/api/assistant` route in `src/app`; this applies if it is restored.)
13. **(Resolved 2026-11-24)** The public-access policy now covers every surface with project data, not only the project page. Residuals: slim map pins (name, developer, status, coordinates) for a whole-MMR view still come back in one request (976 pins today, under the 1000 cap), because pins are public by owner decision (`lists.mapPins`); the default relevance order uses completion even when completion is locked globally; card budgets and limiter counters are in memory, per process.
14. **(Resolved 2026-11-24)** The proxy validates `vp_session` against the sessions table; only a live session of an active user is exempt. Residual: after sign-out or revocation the exemption lasts up to 60 s (cache), and a validated session exempts from the gate only, never from route-level limits.
15. **Limiter and risk state are in memory on one host**, not shared between instances, and reset on restart (blocks themselves are in MySQL and survive restarts). Auto-block decisions are unit-tested, integration-tested against a scratch database (`security/blocks.integration.test.ts`) and covered by `e2e/security.spec.ts`.
16. **Concurrent first enquiries from one new email** (no phone) can create two buyers, because the email index is not unique. Both enquiries are saved; staff merge the buyers.
17. **COOP `same-origin` not yet checked against the YouTube embed** in a browser test (COOP does not apply to iframes, so no breakage is expected). The ~6 s first-navigation stall seen in round 1 is a **headless-only** artefact: on 2026-11-24 it did not reproduce in headed Chromium (see "Round 2", COOP), so COOP stays `same-origin`. Measure performance headed, or with `--disable-features=CrossOriginOpenerPolicy` in headless runs.

## Pre-launch security checklist

Secrets and configuration
- [ ] `AUTH_SECRET` is freshly generated (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) and differs from every dev and CI value.
- [ ] `ADMIN_EMAILS` lists only the owner's address(es).
- [ ] Every admin has replaced the MPIN they were given with their own (Account -> Security). Accounts that should not have MPIN sign-in are disabled.
- [ ] `RATE_LIMIT_MULTIPLIER` and `MAIL_TRANSPORT` are **not set**.
- [ ] `NODE_ENV=production` (PM2 config sets it); `NEXT_PUBLIC_SITE_URL` is the https URL.
- [ ] SMTP uses an app password for a dedicated mailbox, not the main account password.
- [ ] Anthropic key: a dedicated key with a monthly spend limit set in the Anthropic console.
- [ ] S3/R2 (if used): a key limited to one bucket; the bucket is public-read only through `S3_PUBLIC_BASE_URL`.
- [ ] `.env.local` is readable only by the service account.

Server and network
- [ ] HTTPS with a valid certificate; HTTP redirects to HTTPS. Check that the response includes `Strict-Transport-Security`.
- [ ] The reverse proxy **overwrites** (or appends to) `X-Forwarded-For` from its socket peer, `TRUSTED_PROXY` is set for the deployment ("Round 2" table), and the startup log shows no `[security] TRUSTED_PROXY` warning. Port 3000 is not reachable from outside (firewall).
- [ ] The proxy's `client_max_body_size` is about 30m. Proxy timeouts allow up to 120 s for `/api/assistant`.
- [ ] MySQL listens on localhost (or a private network) only. The app uses the DML-only user; root is not used by the app.
- [ ] Exactly one app instance runs (in-memory rate limiter), or a shared limiter is in place.
- [ ] OS and Node are up to date, and automatic security updates are on.

Data and access
- [ ] Daily backups are scheduled, stored off-server and encrypted, and a restore has been tested.
- [ ] Staff accounts have the lowest role they need. Test accounts are disabled.
- [ ] A privacy notice is published and linked from the enquiry form (gap 6).
- [ ] A process exists for erasure and access requests (gap 5).

Verification
- [ ] `npm audit --omit=dev --audit-level=high` is clean, and CI is green on the release commit.
- [ ] As a plain `user`, `/admin` returns 404. As an `agent`, the nav shows only CRM items (plus Source files and Market data), never Agents, Reports, Users, Security or Public access, and another agent's lead returns 404.
- [ ] Anonymous `view-source:` of a project page contains no street address, coordinates, risk band or locked-module content; `Locked` placeholders are shown instead.
- [ ] Anonymous `/api/projects` cards have `address`, `pincode` and `accuracyM` null; `/api/projects?page=51` returns `X-Result-Capped: 1`; `/projects?page=60` shows the list-limit notice; `/api/projects/map?view=72,18.3,74,20.3` returns at most 100 features.
- [ ] `curl -I /admin` shows `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`; anonymous `/api/health` returns only `{"status":"ok"}`.
- [ ] Admin → Security: the event log has entries, "Auto-blocking ON" is shown (migration 036; not "disabled until TRUSTED_PROXY is set"), "Your address" in Service health is your real public IP (not 127.0.0.1), and `security_settings.auto_block_loopback` is 0.
- [ ] Uploading a renamed `.html` or `.svg` file as an image is rejected.
- [ ] Media with "Unknown" rights does not appear on the public project page.
- [ ] `/api/health` shows no secret values. `/robots.txt` lists the production domain and disallows `/admin`, `/api/`, `/account` and `/login`. Admin pages also carry `noindex`.
- [ ] The response headers on `/` include the CSP, nosniff, frame and referrer headers.
