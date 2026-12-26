# Data Dictionary

Defines every business field, where it comes from, and how it is displayed. Table and column definitions are in [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md).

## 1. Confidence classes (shown on every displayed value)

| Class | Meaning | Example | UI |
|---|---|---|---|
| **verified** | Confirmed from an authoritative source (registry, developer document) or by an admin with evidence, and dated | RERA status from registry snapshot; pin placed by an admin from the site plan | ✓ badge + "Verified on {date}, source {x}" |
| **indicative** | From a credible but non-authoritative source, such as a developer marketing site or a broker sheet | "Starting ₹1.2 Cr" on a developer website | "Indicative" label + source + date |
| **estimated** | Computed by us from other data, with the method disclosed | Distance to metro; price per sq ft derived from configurations | "Estimated" label + method tooltip |
| **unavailable** | We have no reliable value | Price is not published | Displays "Unavailable" and is never blank or zero |

## 2. Source dataset: `maharera-registered-projects.csv`

| Column | Type | Meaning | Maps to | Cleaning rule | Confidence |
|---|---|---|---|---|---|
| rera_id | text | MahaRERA registration number | `rera_registrations.rera_id` | Trim, upper-case. Accept `^P\d{11}$` or `^P[RMCP]\d{13}$`. Reject anything else into an error report | verified |
| project_name | text | Name as registered | `registered_name`; seeds `projects.name` | Keep raw. Display name uses title case unless an admin overrides it | verified (as registered) |
| promoter_name | text | Legal promoter entity | `developers.legal_name` via `normalized_name` | Blank → developer unavailable. Group mapping is manual or rule-based | verified (entity); group = indicative until reviewed |
| project_type | text | Registry category | `project_type` | Residential / Group Housing → residential; Commercial → commercial; Mixed → mixed; Plotted → plotted; Others → others | verified |
| status | text | Registration status | `status` | Direct enum. Flag `completion_passed` if ongoing* and proposed_completion < as_of | verified as of snapshot |
| district | text | Registry district | `raw_district` → `district_id` | Alias table, e.g. Raigarh → Raigad, DHARASHIV → Dharashiv | verified |
| taluka | text | Taluka or Mumbai ward group | `raw_taluka` → `taluka_id` | Alias table for "Ward GNorth", "CTSO …" | verified |
| pincode | text(6) | Postal code | `pincode` | Must match `^[1-9]\d{5}$`; otherwise NULL + flag. Flag if outside district ranges | verified (as registered) |
| registration_date | date | Date registered | `registration_date` | ISO parse | verified |
| original_completion | date | Completion date at registration | `original_completion` | ISO parse; blank → NULL | verified |
| proposed_completion | date | Current committed completion date | `proposed_completion` | ISO parse. If later than original → shows "Extended by N months" | verified |
| total_units | int | Number of units | `total_units` | Blank → NULL (unavailable). Over 3,000 → review flag | verified when present |
| as_of | date | Snapshot date | `snapshot_as_of` | Required | – |

## 3. Derived / platform fields

| Field | Definition | Confidence |
|---|---|---|
| project.derived_status | Most "active" status across its registrations (ongoing > ongoing_extended > abeyance > completed > lapsed > deregistered) | estimated (rule disclosed) |
| delay_months | months(proposed_completion − original_completion), per registration | estimated (from verified inputs) |
| completion_passed flag | ongoing* status with proposed_completion < snapshot date | estimated |
| project.location | Point. Only set from a verified placement or a geocoder result at or above the accuracy threshold | verified / indicative (geocoded) |
| location_status | verified / geocoded / pending | – |
| distance_to_{feature} | Straight-line or route distance from project to the nearest infra feature, via PostGIS | estimated |
| data_completeness_score | Share of key fields that are non-unavailable, weighted. Drives the ●●●○ indicator | estimated |
| price_* | Only from a sourced document or site; never inferred from neighbours | indicative / verified |

## 4. Controlled vocabularies

- **rera_status:** ongoing, ongoing_extended, completed, lapsed, deregistered, abeyance, unknown
- **project_type:** residential, commercial, mixed, plotted, others
- **geo_level:** region, district, taluka, ward, market_zone, locality, micro_market
- **enquiry_type:** brochure, price, site_visit, callback, general
- **enquiry status:** new, contacted, qualified, visit, won, lost, spam (kept in sync from the lead stage; see §6)
- **lead stage** (`enquiries.stage`, the Kanban column): new_lead, contacted, follow_up, site_visit, negotiation, closing, won, lost, on_hold
- **lead priority:** low, normal, high, urgent
- **lead source:** website, contact_form, walk_in, phone, whatsapp, referral, partner, campaign, other
- **contact method / outcome:** call, whatsapp, email, sms, meeting, other / reached, no_answer, busy, call_back, interested, not_interested, wrong_number, other
- **follow-up status:** pending, done, missed, cancelled
- **site-visit status:** scheduled, completed, rescheduled, cancelled, no_show
- **offer status:** discussing, offered, countered, accepted, rejected, withdrawn
- **closing step status:** not_started, in_progress, done, not_applicable (verification: pending, in_progress, verified, issues)
- **closing document status:** required, requested, submitted, verified, rejected, waived
- **buyer purpose / funding:** self_use, investment, both, other / home_loan, self_funded, mixed, undecided
- **security event category / severity:** auth, rate_limit, authz, bot, block, export, admin, system / info, low, medium, high, critical
- **public access state** (`public_access_rules.is_public`): 1 public, 0 locked, NULL no rule (inherit)
- **ip block kind / source** (`ip_blocks`): block, allow / manual, auto
- **block incident ip_source** (`security_block_incidents.ip_source`): xff-direct, xff-trusted, cf-connecting-ip, vercel
- **offender status** (Admin → Security → Blocked visitors, computed): blocked (minutes left), blocked permanently, allowlisted, not blocked
- **TRUSTED_PROXY presets:** loopback, private, cloudflare, vercel (plus literal IPs/CIDRs)
- **media source** (`media_source_candidates.source`): developer_site, developer_youtube, brochure_pdf, wikimedia_commons, openverse, mapillary
- **media candidate status:** pending, approved, rejected, duplicate, skipped, failed
- **media candidate proposed rights:** official_builder, cc_licence, public_domain
- **media_rights:** owned, licensed, developer_permission, public_domain, unknown (unknown = never public)
- **budget_band (INR):** < 50 L, 50 L–1 Cr, 1–2 Cr, 2–5 Cr, 5 Cr+

## 5. Display rules

- Dates show as month + year for completion (e.g. "Dec 2027") and as a full date for verification stamps.
- Money is shown in INR using Lakh/Crore notation (e.g. "₹1.25 Cr"). Price is never shown without its confidence class.
- Missing values display as "Unavailable", never "0" or "—" without explanation.
- RERA status is shown with an "as of {snapshot date}" stamp.
- On the public project page a locked field shows "Locked — sign in" and a locked section shows its title with a sign-in link. The locked value is never sent to the browser (not in HTML, RSC payload, JSON-LD, metadata or FAQ).
- CRM dates are entered and shown in IST; they are stored in UTC like every other `DATETIME`. Rupee amounts in negotiations are whole rupees.

## 6. CRM fields (added 2026-11-23, migration 032)

| Field | Definition | Source |
|---|---|---|
| buyer | One person, identified by a unique E.164 phone (`+91XXXXXXXXXX`); email-only buyers are allowed. Family members who share a phone become one buyer (owner decision 7) | Public enquiry form, contact form, or staff entry |
| lead | One enquiry (`enquiries` row). A buyer can have many leads | As above |
| stage | Where the lead is in the sales pipeline. Transition rules (owner decision 5, `checkTransition` in `src/lib/crm/pipeline.ts`): any forward move; back one stage only; Won, Lost and On hold from any stage; leaving Won or Lost (reopening) is admin only; a lead on hold may resume into any active stage | Staff action, recorded in `lead_stage_history` |
| status (legacy) | Derived from stage: follow_up, negotiation and closing → qualified; on_hold → contacted; spam is a status-only flag on a Lost lead | Computed |
| days in stage | Whole days since `stage_changed_at` | Computed |
| lead_source | Channel the lead came from. Public project enquiries are `website`; the contact page is `contact_form` | Set on creation |
| assignment | `enquiries.assigned_to`. No auto-assignment (owner decision 6); editors and admins assign. Agents see only leads assigned to them | Staff action |
| notifications | In-app reminders: `lead.assigned`, `lead.new`, `follow_up.due`, `follow_up.overdue`, `visit.upcoming`, `closing.deadline`. Generated when an admin page loads, at most every 5 minutes per user; no email yet (owner decision 8) | Computed |

## 7. Public-access keys (added 2026-11-23, migration 034)

`PUBLIC_ACCESS_REGISTRY` in `src/lib/access.ts` lists every section and field of the project page the policy governs. Defaults:

| Public by default | Locked by default | Fixed team-only (not lockable) |
|---|---|---|
| `header` (always), `overview`, `overview.media`, `overview.brochures` (owner decision 3), `facts`, `facts.type`, `facts.completion`, `facts.units`, `facts.price`, `facts.dataNotes`, `registration`, `registration.promoter`, `registration.dates`, `registration.history` | `header.address` (the hero shows taluka/district instead, owner decision 1), `overview.riskBand`, `overview.coverage`, `facts.address`, `facts.location`, and every dossier module `m-land` … `m-sources` (02–16) | `fixed.pendingReview`, `fixed.manualReview`, `fixed.reviewStates`, `fixed.fileLinks` |

A field key governs that value everywhere on the page (hero, key facts, registration table, overview, FAQ, JSON-LD, metadata). Items marked sensitive ask for confirmation before an admin makes them public.

**Since 2026-11-24 the same keys govern every surface outside the project page** (lists, map, search suggestions, facets, compare, area, developer and builder pages, account, AI assistant). Two keys were added:

| Key | Kind | Default | Governs |
|---|---|---|---|
| `lists` | section | public, fixed (not lockable) | Group "Maps, lists and search" on Admin → Public access |
| `lists.mapPins` | field, sensitive | public (lockable) | Map pins and card coordinates. Locking also hides the map-area (`bbox`/`view`) filter from the public |

How a project card maps to the keys (`src/lib/access.ts`, "list surfaces"):

| Card value | Key |
|---|---|
| Name, slug, status, developer, MahaRERA IDs, taluka/district, location status | always public (header) |
| Type | `facts.type` |
| Completion, extension vs original | `facts.completion` |
| Units, unit totals, "known for" counts | `facts.units` |
| Price min/max, confidence, basis, date | `facts.price` |
| Street address, PIN code | `header.address` (public sees taluka/district) |
| Location accuracy, "Location approximate" | `facts.location` |
| Pin and card coordinates | `lists.mapPins` |
| Card photo | `overview.media` (and its section) |
| Configurations (compare) | `m-units` |
| Registration dates | `registration.dates` |
| Nearby infrastructure | `m-location` |
| Developer page: company registry, directors | `m-promoter` |
| Developer page: court and insolvency records | `m-legal` + `m-insolvency` |

A locked value is sent as `null` in JSON and shown as "Locked" (or "Locked — sign in") in pages and in assistant answers. Filters and sorts that would reveal a locked value are ignored for public visitors (see [API_DOCUMENTATION.md](API_DOCUMENTATION.md)).

## 8. Security and anti-scraping fields (added 2026-11-24, migration 036)

| Field | Definition |
|---|---|
| validated session | A `vp_session` cookie whose keyed hash matches a live `sessions` row of an active user, checked by the proxy (cached 60 s). Any role. Exempts the visitor from gate limits, risk scoring and auto-blocks |
| public visitor | Anonymous, or signed in with role `user`. Subject to the public-access policy, the 50-page depth cap and the daily card budget |
| ipKey | The key every counter and block uses: the IPv4 address, or the IPv6 /64 |
| card budget | Project cards sent to a public visitor per day: 3,000 per address (anonymous), 6,000 per account (role `user`). A full map card counts ¼; slim pins and the project page do not count |
| risk score | Weighted, explainable signals (rate-limit strikes up to 80, card enumeration 30, fake crawler 40, probe paths 15 each up to 45, sign-in failures 5 each up to 30, automation UA 15, missing UA 10, client-written multi-hop X-Forwarded-For 10). Blocking threshold `risk_block_score` (80) |
| automatic block | A 30-minute `ip_blocks` row (`source = 'auto'`, `auto_block_minutes`) written when a signed-out address reaches the threshold |
| repeat number | `security_block_incidents.repeat_number`: 1 for an address's first automatic block, 2 for the next one after the first expired, and so on |
| offender | All incidents of one address, grouped on Admin → Security; "repeat offender" when it has more than one block |
| shared address | An address that showed 6 or more User-Agent families (for example carrier-grade NAT). Recorded but not blocked |
| UA fingerprint | First 16 hex characters of sha256 of the version-stripped main User-Agent, used to group offenders |

## 9. Media-source fields (added 2026-11-24, migration 037)

| Field | Definition |
|---|---|
| match basis | How a candidate image is tied to the project: an editor-approved developer page, an OSM element's image/wikidata tag, a Wikidata item's P18, or a brochure already attached to the project |
| match confidence | 0–1. Developer-site images from another host than the approved site get 0.6 and wait for review |
| proposed rights | The rights the image gets on approval: `official_builder` (developer site, YouTube, brochure), `cc_licence` or `public_domain` (Commons). Open-licence images stay `link_only` (never public) until approved |
| attribution | For Commons: "Author · Licence · via Wikimedia Commons". The project page links the licence URL and the source page for `cc_licence` and `public_domain` images |
