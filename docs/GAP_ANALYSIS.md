# Gap analysis: what stands between the app and a complete product

*16 Dec 2026. Read-only review of code, docs and the live `vpapp_mmr` database, plus the field-editing build of the same day.*

**How to read this.** Each item is one of four types:
- **Bug:** verified in the code.
- **Gap:** a missing feature or requirement.
- **Risk:** a security or operations exposure.
- **Polish:** a small improvement.

Severity is **H** (blocks launch or loses leads/data), **M** (hurts users or staff) or **L** (minor). Items are grouped by who they affect. In each group they are ordered by severity.

## Done in this round (owner request 2026-12-16)

| Feature | Where |
|---|---|
| Staff with an Agent login or above can edit field data. Every change goes live at once and is audited. Publishing and registry edits stay with editors. | `/admin/projects/[id]`, `app/admin/projects/actions.ts`, `field-actions.ts` |
| Location: device GPS ("Use my current location"), in addition to map click, drag pin, typed or pasted coordinates and address search. GPS accuracy is saved with the pin. | `components/admin/PinEditor.tsx`, `lib/locations.ts` |
| Photos and videos: upload, the phone camera (native capture) or the in-app camera, plus edit, reorder, cover photo and delete. Uploads go in resumable 8 MB chunks. **Compression:** photos are resized to WebP with location metadata removed. Videos are converted to H.264 MP4 (CRF 24, up to 1080p and 30 fps, fast-start) with a poster frame. Test: a 43.7 MB clip became 8.5 MB at full 1080p. | `components/field/*`, `lib/field/media-store.ts`, `/api/admin/uploads` |
| Site contacts (Sales Manager, Resource Team, Site Head, CRM, Channel Partner Manager…). **Staff only.** They have call, WhatsApp and email links, and phone and email are redacted from the audit log. | `lib/field/contacts.ts`, `ContactsEditor.tsx` |
| Configurations: 1 RK, Studio, 1–6 BHK including the .5 sizes, Penthouse, Row house, Plot, Shop, Office and Showroom. **Converted** units (e.g. 2 BHK converted from 1.5 BHK) and **Jodi** units (2 or 3 flats, e.g. 1 BHK + 2 BHK). Optional units available and notes. | `lib/field/config-types.ts`, `EditorForms.tsx` |
| Add another project for the same developer or builder (pre-launch or a new phase). It is saved as a draft until an editor publishes it, and the public page says "No MahaRERA registration linked yet". | `/admin/projects/new`, `lib/field/new-project.ts` |
| Documents: floor plan, flat layout, master plan, brochure, price sheet, payment plan, specifications, approvals, location map, legal and other. Add, retitle, change type, reorder and delete. Price sheets, payment plans, approvals and legal papers are **always staff-only**. | `Documents` section of the editor |
| Fixed: files uploaded after `next start` returned 404 until a restart, because Next reads `public/` once at startup. `/uploads/[...key]` now serves them, with Range support for video. | `app/uploads/[...key]/route.ts` |

**Verification:**
- Migration 039 was applied to `vpapp_mmr` after a backup.
- `tsc` and `eslint` are clean.
- Unit tests: 1,244 passed, 0 failed. This includes 9 new tests and the updated location action test.
- E2E: `phase1` + `phase3-10-flows` (updated for the new forms) + new `field-editing` gave 26 passed. The one desktop skip was then fixed and passes.
- A manual production-build run as an agent and then an editor covered every flow above. It found no contact leak on the public page and no console errors.

---

## Third round (16 Dec 2026): owner points 1–4 and follow-ups

| Item | Status |
|---|---|
| Builder asking + optional sellable price per configuration | Done (migration 041). Public sees asking only; staff see both. |
| Staff-only sign-in; buyers request a consultation | Done (`/consultation`; saved projects stay on the device at `/saved`) |
| Possession / soft-possession dates | Done, staff only |
| Offline sync + server URL in the app | Done (`/api/offline/*`), APK rebuilt |
| “Forgot PIN” with the admin master PIN | Done; the hash ships in the APK, so it is a convenience control, not strong security |
| Edit from the project page (whole project or one section) with MPIN confirmation | Done; the header Admin link is shown on every screen size |
| Staff project notes (admin-only delete) | Done (migration 042) |
| Phone/tablet layout | Automated check at 360/412/768/1024 px (`e2e/layout-audit.spec.ts`); staff header overflow at 768 px fixed |

## High-severity fixes (16 Dec 2026, second round)

Audience note from the owner: the app is used only by Vantique staff and direct buyers with limited data. Public reach (map coverage for anonymous visitors, SEO) is therefore lowered to M.

| Item | Status |
|---|---|
| A1 staff invites | Done: Admin → Users → Add a staff member |
| A2 / C1 / C3 email outbox | Done: `lib/outbox.ts`, `npm run jobs:run` (migration 040) |
| E1 / S2 visibility | Done: Admin → Launch checklist (`/admin/launch`) + dashboard banner |
| O2 backups | Done in code; scheduling needs the owner's OK |
| S1 offline app lock | Done; “Forgot PIN” uses the admin master PIN (stored hashed); APK rebuilt 16 Dec |
| O1 git | `.gitignore` fixed; first commit awaiting go-ahead |
| P1, P2, O3 | Need field work or owner provisioning (hosting, SMTP), not code |

## Public site (buyers)

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| P1 | Gap | M | **Map coverage 4.3%**: 976 of 22,674 projects have a pin, only 3 are human-verified, and 242 of 9,841 ongoing projects are on the map. | Use the new GPS pin in the field. Re-run `geo:osm-locate` when Overpass is up and bulk-approve in Location review. Prioritise by page views. |
| P2 | Gap | M | **Thin project pages**: 0 descriptions, 7 addresses, 0 amenities, media on 41 projects, configurations on 61. | Field-team drive on the top ~500 ongoing projects, using the new editing screens. |
| P3 | Gap | M | No price or BHK filter on the explorer (only status, type, possession year and units). | Add price-band and unit-type filters on `project_configurations`, hidden when there is no data. |
| P4 | Gap | M | Saved-search alerts do not exist: `saved_searches.notify` is never read. | Add a notify toggle and a daily job that emails new matches. |
| P5 | Gap | M | Buyers get no confirmation after an enquiry; only the sales inbox is emailed. | Send a confirmation email (WhatsApp template later). |
| P6 | Gap | M | WhatsApp click-to-chat is off (`NEXT_PUBLIC_WHATSAPP_NUMBER` is unset) and is not on the project page. | A project-page button with the project name and RERA ID prefilled; read the number from Site settings. |
| P7 | Gap | M | Under-construction metro lines and highways are missing from the map layers (82 operational stations only). | Run `geo:highways`; import metro lines with a status field. |
| P8 | Bug | M | A project merged into another phase becomes unpublished, so its URL returns 404. Saved projects vanish and SEO is lost. | Store `merged_into_id` and redirect permanently to it. |
| P9 | Gap | L–M | Search has no typo tolerance (`LIKE` only) and suggestions ignore builder and brand names. | Add a FULLTEXT/ngram index or a fuzzy fallback; include `builders`. |
| P10 | Gap | L–M | UTM attribution is lost after the first page, and the contact form captures none. | Keep first-touch UTM in sessionStorage and send it from both forms. |
| P11 | Bug | L | The account page shows internal CRM status labels to buyers, including "spam" and archived leads. | Map them to buyer labels (Received, In progress, Closed) and hide archived leads. |
| P12 | Gap | L | Enquiries sent while signed out never appear in the buyer's account. | Also match on the verified email. |
| P13 | Gap | L | Buyers can only sign in with an email code; phone sign-in is common in India. | SMS or WhatsApp OTP once a provider is chosen. |
| P14 | Polish | L | `compare/page.tsx:122` contains a raw NUL byte, so tools treat the file as binary. | Use the `"\u0000"` escape. |

> Not a gap: the AI assistant page was removed on purpose (owner decision of 2026-11-18, covered by an e2e test). `docs/HANDOVER.md` still lists `/assistant`. Update the doc.

## Sales agents in the field

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| A1 | ✅ Fixed | ~~H~~ | ~~**There are no agent accounts and no way to invite one**~~ Admin → Users → **Add a staff member** (temporary MPIN; welcome email when SMTP works): 3 admins, 0 agents and 0 editors. Accounts are created only by an email-code sign-in, which needs SMTP. | An admin "Add staff" form: email or phone, role, temporary MPIN. |
| A2 | ✅ Fixed | ~~H~~ | ~~Agents get no notifications outside the app~~ The outbox emails each staff member their unread notifications every 5 min; reminders are generated for everyone. Remaining: web push. Original: for new leads, due follow-ups or visits; everything is in-app only. | Email on assignment plus a daily digest; web push later. |
| A3 | Gap | M | No "share with buyer". A public link opens a mostly locked dossier. | A signed, expiring share link per lead, with a WhatsApp share button. |
| A4 | Gap | M | No directions, call or WhatsApp links on site-visit rows. | An OSM or `geo:` directions link plus tel and WhatsApp buttons (the site contacts are now available). |
| A5 | Gap | M | Buyers get no confirmation or reminder for a site visit. | Confirmation plus a reminder the day before. |
| A6 | Gap | M | The CRM is online-only and cannot be installed; the offline app has no CRM. | PWA manifest with an offline queue for walk-in leads and contact logs. |
| A7 | Gap | L–M | No calendar export of visits or follow-ups. | Per-visit `.ics` file or a private feed per agent. |
| A8 | Gap | M | Photo GPS (EXIF) is not offered as a pin suggestion. Uploads deliberately strip it for privacy. | Read the GPS before stripping and offer "use this photo's location". |

## Admins and editors

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| E1 | Owner action | **H** | **Go-live settings are empty** (now shown on Admin → **Launch checklist** and as a dashboard banner): legal name, address, grievance officer, MahaRERA agent number and phone. The privacy page grievance block does not render. | Owner fills Admin → Content → Settings; block launch until the checklist is green. |
| E2 | Gap | M | Registry data is a month old (last import 16 Nov); refresh is manual. | Monthly scheduled dry run plus an admin notification to publish. |
| E3 | Gap | M | `C:\xampp\htdocs\VPapp\projects` is missing, so 90 source files 404 and the `dossier-admin` e2e fails. | Restore it if it is still wanted, or clear the rows. |
| E4 | Bug | L | Enrichment job #2 has been stuck in `running` since 17 Nov, with no recovery. | A stale-job reaper: mark jobs running over 2 h as failed. |
| E5 | Bug | M | The monitor health job fails (exit 2 when Overpass is down) and is not scheduled. | Treat Overpass down as a warning; register the monitor task. |
| E6 | Gap | L–M | No CSV export of leads or buyers. | Audited export for editors and above. |
| E7 | Gap | L | The image importer was never applied and has no npm script. | Add the script; run `--apply` with owner approval. |
| E8 | Gap | L | OCR skips scanned PDFs and DOCX/XLSX. | pdf.js rasterisation plus tesseract; mammoth/xlsx readers. |
| E9 | Gap | L | No review queue for staff field edits. Edits go live by owner decision, but nobody gets a digest of what changed. | A weekly "changes by staff" digest from `audit_log`. |

## CRM

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| C1 | ✅ Fixed | ~~H~~ | ~~A failed sales-inbox email is never retried.~~ Retried with backoff (5 min → 6 h, 10 attempts) by the outbox; unsent leads show on the Launch checklist and dashboard banner. Original: Without SMTP every lead email fails silently while the buyer sees success. | Retry job for `notified_at IS NULL` plus a dashboard alert. |
| C2 | Gap | M | Nobody is alerted to unassigned leads; with 0 agents and no SMTP a lead can sit unseen. | Email admins on new unassigned leads; add an SLA badge. |
| C3 | ✅ Fixed | ~~M~~ | ~~SMTP is called inside the enquiry request with no timeouts~~ 10/10/20 s timeouts; failures go to the outbox. Original: (nodemailer defaults are minutes). | ~10 s timeouts; send after the response. |
| C4 | Gap | M | No SMS or WhatsApp integration at all. | Choose a WhatsApp template provider (lead acknowledgement, visit reminder). |
| C5 | Gap | L–M | Consent is a bare yes/no flag (DPDP): no consent text version and no do-not-contact flag. | Add `consent_version`, `consent_at` and `buyers.do_not_contact`. |
| C6 | Risk | L | Duplicate buyers are possible from simultaneous email-only enquiries. | Unique normalised email, or merge tooling. |

## Security and privacy

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| S1 | ✅ Fixed (rebuild APK) | ~~H~~ | ~~**The offline APK holds the full team-only dataset with no lock.**~~ 6-digit PIN (PBKDF2), lockout 30 s doubling, re-lock after 2 min in background, data loads only after unlock, 120-day build expiry. Open: the “Forgot PIN” policy (owner decision) and rebuilding the APK. Original: | App PIN or biometric, a build expiry, encrypted data. |
| S2 | Partly fixed | **H** | Production checklist unmet (now checked live on Admin → Launch checklist): the DB user is `root`, `TRUSTED_PROXY` is unset, SITE_URL is localhost, no SMTP. | Follow the SECURITY.md pre-launch checklist. |
| S3 | Risk | M | No retention or erasure tooling for enquiries, OTPs and sessions; no buyer "delete my data". | Scheduled purge plus an admin "erase buyer" action. |
| S4 | Risk | M | The project enquiry form has no privacy-notice link (DPDP). | Link `/privacy` in the consent label. |
| S5 | Risk | M | Staff accounts have no second factor and no new-device alert. | Sign-in alert email; TOTP for admins. |
| S6 | Risk | L–M | Enquiry rate limits are strictly per IP, so phones behind carrier NAT can be refused. | Reuse the visitor-limit keying. |
| S7 | Risk | L | CSP allows `'unsafe-inline'` scripts. | Nonce-based CSP. |
| S8 | Risk | L | Staff uploads have no virus scan. Type checks are by file bytes; PDFs are stored as uploaded. | ClamAV scan of PDFs before they become public. |

## Mobile and offline app

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| M1 | ✅ Fixed | ~~M~~ | ~~No lead capture or sync in the offline app.~~ Staff sign in in the app (server URL in Settings); project edits, walk-in leads, contact logs and follow-ups queue offline and sync via `/api/offline/*` (docs/OFFLINE_SYNC_API.md). | — |
| M2 | Partly fixed | M | Project data now updates over the air from the change feed after sign-in. The app itself still updates by sideloading. | "Data as of" warning plus Play internal testing or MDM. |
| M3 | Risk | M | The APK signing key exists only on this PC. | Back it up to a password manager now. |
| M4 | Gap | M | No iOS build (needs a Mac and an Apple account). | Owner decision; TestFlight. |
| M5 | ✅ Mostly fixed | L | 34 app unit tests (sync queue, formatting, master PIN) plus a server integration test of the offline API. Not yet tested on a real device. | Schema smoke test between the export script and `main.ts`. |

## Performance, SEO and accessibility

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| X1 | Risk | M | Every public page is `force-dynamic` with no ISR; on dev `/projects` takes 4 s. | Per-route `revalidate` for anonymous HTML. |
| X2 | Gap | L | The sitemap leaves out about 12.8k completed or lapsed projects and has no index file. | Sitemap index split by type. |
| X3 | Polish | L | The default OG image is a 506 KB, 3000 px PNG. | 1200×630 WebP; per-project OG images. |
| X4 | Polish | L | Gallery images have no responsive `srcset`. | `next/image` or sharp variants. |
| X5 | Polish | L | Leftover boilerplate files (`public/*.svg`, `.next-perf`). | Delete them. |

## Operations and deployment

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| O1 | Ready, awaiting go-ahead | **H** | **No version control history** (.gitignore now also excludes the 242 MB `.next-perf` build folder and `data/projects-extract`): no commits and no remote, so there is no rollback point. | Initial commit now; push to a private GitHub repo. |
| O2 | ✅ Mostly fixed | **H** | Backups are irregular. Now: `npm run jobs:run` takes a daily backup into `backups/daily` (keeps 30; manual backups untouched) and copies backups + uploads to `BACKUP_COPY_DIR` when set. Remaining: schedule it (scripts/register-jobs-task.ps1 or the PM2 `mmr-jobs` app), choose the off-site folder, restore drill. Original: (a 25 Nov → 15 Dec gap), stay on the same disk and are not scheduled. | Daily scheduled `db:backup`, an encrypted off-site copy, a restore drill. Uploaded media (`public/uploads`) needs backing up too. |
| O3 | Gap | **H** | Hosting, domain, SMTP, S3/R2 and the Anthropic key are not provisioned. Without SMTP nobody can sign in by email code in production. | Provision. With S3/R2 set, uploads go there automatically. |
| O4 | Gap | M | No error tracking or uptime monitoring. | `instrumentation.ts` with `onRequestError` plus an uptime check on `/api/health`. |
| O5 | Gap | M | No scheduler for recurring jobs (registry refresh, security cleanup, OTP purge, monitor, backup). | One cron or Task Scheduler file, documented. |
| O6 | Risk | M | Production needs **ffmpeg** on the server for video compression. Without it videos are marked "Compression failed" with a retry button. | Install ffmpeg on the host, or set `FFMPEG_PATH`. |
| O7 | Risk | L | Limiter counters and the video queue are in memory: one PM2 instance only. A restart resumes queued videos when their project is next opened. | Keep one instance, or move to a DB-backed queue. |
| O8 | Polish | L | Docs drift: DEVELOPMENT_PROGRESS stops at 24 Nov, taluka boundaries are listed as 9/25 (now 21/25), and DEPLOYMENT_GUIDE mentions migrations up to 035 (now 039). | Docs refresh pass. |

## Testing

| # | Type | Sev | Item | Suggested fix |
|---|---|---|---|---|
| T1 | Gap | M | The full e2e suite has not been run end-to-end since the 24 Nov fixes (only targeted specs since). | Run `npm run e2e` in full before launch. |
| T2 | Gap | M | CRM forms (follow-ups, visits, offers, closing) have no e2e coverage. | Add specs. |
| T3 | Gap | M | No tests for mail, storage or notification generation. | Unit tests with a fake transport. |
| T4 | Gap | L | No e2e for video upload and compression; it was verified manually with a 44 MB clip. | Add a short-clip spec (needs ffmpeg on CI). |

## Data snapshot (16 Dec 2026)

| Item | Value |
|---|---|
| Projects | 22,674, all published |
| On the map | 976 (973 auto-geocoded, 3 verified) |
| With configurations | 61 (276 rows) |
| With media | 41 |
| Users | 3 admins, 0 agents, 0 editors |
| Enquiries | 1 |
| `site_settings` rows | 0 |
| Last registry import | 16 Nov 2026 |
