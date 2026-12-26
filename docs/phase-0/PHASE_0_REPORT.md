# Phase 0 — Discovery & Design Report

**Project:** MMR Real Estate Intelligence Platform
**Phase:** 0 (discovery, analysis, design — no application code)
**Date:** 2026-11-16
**Status:** Complete — awaiting approval to start Phase 1

This report is the single Phase 0 deliverable. It links to the persistent project documents at the repo root, which carry the detailed specs forward into later phases.

| # | Deliverable | Where |
|---|---|---|
| 1 | Website analysis report | §1 below |
| 2 | Worksheet / dataset analysis | §2 below + [data_quality/](data_quality/) |
| 3 | Data dictionary | [DATA_DICTIONARY.md](../../DATA_DICTIONARY.md) |
| 4 | Duplicate & missing-data report | §3 below + [data_quality/](data_quality/) CSVs |
| 5 | Geographic coverage plan | §4 below |
| 6 | Proposed architecture | §5 below + [PROJECT_PLAN.md](../../PROJECT_PLAN.md) |
| 7 | Database design | [DATABASE_SCHEMA.md](../../DATABASE_SCHEMA.md) |
| 8 | UI wireframes | §6 below |
| 9 | Phase-wise roadmap | [PROJECT_PLAN.md](../../PROJECT_PLAN.md) §Roadmap |
| 10 | Third-party APIs & costs | §7 below |

---

## 1. Website analysis — reference site (ovation.ae/map)

> Studied only for **functionality and UX**. No source code, copy, imagery, pin artwork, fonts-as-branding, colour scheme or data from the reference will be reused. Our platform gets its own visual identity (white / light grey / navy) and its own data sourced from MMR public records.

### 1.1 How the reference is built

| Aspect | Observation | Implication for us |
|---|---|---|
| Host site | WordPress + Houzez real-estate theme + Elementor page builder | We build natively in Next.js; no CMS theme lock-in |
| Map | A separate single-page app (Vite build on Cloudflare Pages) embedded via `<iframe>` in the WordPress page | We render the map **in-page** so it is crawlable, shares auth/compare state, and deep-links cleanly |
| Map engine | MapLibre GL with an OpenFreeMap vector style | We use Mapbox GL JS (as specified). MapLibre stays a documented fallback if Mapbox cost becomes an issue |
| Data | ~200 projects hard-coded as a static array inside the JS bundle | Ours is database-driven (PostGIS), filtered server-side, with provenance on every field |
| Pins | Image pins per developer, default + selected states | We use data-driven symbol/circle layers with clustering (scales to 20k+ points; image-per-pin does not) |
| Deep links | Parent page forwards `area`, `project`, `id`, `src`, `utm_*` query params into the iframe | We support shareable URL state for filters, selected project, map viewport, and UTM capture into enquiries |
| Lead capture | Modal forms: brochure / payment plan / floor plan request (name, phone/WhatsApp, budget band, email); "book a 15-min call" with preferred time; floating WhatsApp button | We provide equivalent enquiry types, stored in our CRM with consent + source attribution |
| Other | Compare panel (Houzez), login/reset modals, developer mega-menu, area landing pages, slug project URLs, Google reviews widget, GTM/GA4/Ads | Compare up to 4, accounts, developer directory, locality pages, slug URLs, analytics via consent-aware GTM |

### 1.2 Data shape observed in the reference (for gap analysis only)

Each map record carried roughly: id, project name, community, lat/lng, display price ("From AED …"), numeric from-price, handover quarter, type (res / villa / com), page URL, developer, hero image, pin images, bedrooms (optional), sale status (On Sale / Out of Stock / Announced / EOI).

Quality of that dataset (counts from ~200 parsed records): page URL missing on ~65%, numeric price missing on ~45%, bedroom info on <50%. **Takeaway:** even a polished competitor ships patchy data — our differentiator is *transparent completeness*: every field shows whether it is verified, indicative, estimated or unavailable, and when/where it came from.

### 1.3 Where we go further than the reference

1. Region-scale data (MMR has ~22.7k RERA-registered projects vs ~200 on the reference).
2. Regulatory truth: MahaRERA registration number, status (ongoing / extended / lapsed / completed / deregistered / abeyance), original vs revised completion dates — a delay indicator the reference cannot show.
3. Real boundaries (district → taluka/ward → locality → micro-market polygons) and infrastructure overlays (metro, rail, roads, airport).
4. Server-side search, filters and SEO pages per project, locality and developer.
5. AI assistant constrained to answer only from our database with citations.
6. CRM: enquiries, assignment, status pipeline, audit trail.
7. Provenance + confidence on every record; verified data never auto-overwritten.

---

## 2. Dataset analysis — `maharera-registered-projects.csv`

**No Excel workbooks (.xlsx) were found in the workspace.** One CSV was provided and analysed in full. If further Excel worksheets exist (price sheets, inventory, developer lists, media lists), please upload them — the same profiling pipeline will run on them and this section will be extended.

### 2.1 File profile

| Property | Value |
|---|---|
| Rows | 50,566 (one per RERA registration) |
| Columns | 13 |
| Snapshot date (`as_of`) | 2026-11-14 (single value — one snapshot) |
| Coverage | All of Maharashtra (37 district values) |
| Primary key | `rera_id` — unique, no duplicates |
| Encoding / whitespace | Clean UTF-8, no leading/trailing whitespace issues |
| Source (inferred) | MahaRERA public project registry. **Exact source URL and extraction method must be confirmed by the owner** and will be recorded in `sources`. |

### 2.2 Columns

| Column | Fill | Notes |
|---|---|---|
| rera_id | 100% | Two formats: legacy `P` + 11 digits (44,829 rows, 2017→May 2026) and new 15-char `PR`/`PM`/`PC`/`PP` + 13 digits (5,737 rows, from Sep 2024). Validation must accept both |
| project_name | 100% | Free text, mixed case; 46,315 distinct; some are survey/plot descriptors not marketing names |
| promoter_name | 99.2% | 414 blank statewide (132 in MMR). Same group appears under multiple legal entities (e.g. *Lodha Developers Ltd* vs *Macrotech Developers Ltd*) — needs developer-group mapping |
| project_type | 100% | 5 values: Residential / Group Housing, Others, Mixed, Plotted, Commercial |
| status | 100% | 6 values: completed, ongoing, ongoing_extended, lapsed, deregistered, abeyance |
| district | 100% | 37 values; Raigad appears as `Raigarh`; one upper-case `DHARASHIV` variant |
| taluka | 100% | 274 values; Mumbai uses ward groups ("Ward ABCD", "Ward GNorth") and "CTSO …" variants |
| pincode | 99.99% | 3 blank; some out-of-district values |
| registration_date | 100% | 2017-05-09 → 2026-11-08 |
| original_completion | 99.99% | 2 blank |
| proposed_completion | 100% | Differs from original in 15,622 rows (extensions) |
| total_units | **43.5%** | 56.5% blank; median 59; max 35,245 (outliers need review) |
| as_of | 100% | Snapshot date |

**Not in the file** (must come from other sources or stay "unavailable"): coordinates, address, locality/micro-market, prices, configurations (BHK), carpet areas, amenities, images, brochures, developer contact, possession status details.

### 2.3 MMR subset

MMR filter = districts Mumbai City, Mumbai Suburban, Thane, Palghar + Raigad talukas Panvel, Uran, Karjat, Khalapur, Pen, Alibag (MMRDA-region talukas; final list to be confirmed — see §4).

| District | Rows | Ongoing | Ongoing (extended) | Completed | Lapsed | Dereg. | Abeyance |
|---|---|---|---|---|---|---|---|
| Mumbai City | 1,320 | 418 | 205 | 435 | 250 | 5 | 7 |
| Mumbai Suburban | 6,425 | 2,135 | 803 | 2,516 | 942 | 14 | 15 |
| Thane | 7,064 | 2,399 | 692 | 2,765 | 1,095 | 44 | 69 |
| Palghar | 2,763 | 1,043 | 371 | 943 | 385 | 14 | 7 |
| Raigad (MMR talukas) | 5,102 | 1,381 | 394 | 2,378 | 915 | 33 | 1 |
| **Total** | **22,674** | **7,376** | **2,465** | **9,037** | **3,587** | **110** | **99** |

By type (MMR): Residential 14,220 · Others 6,159 · Mixed 1,354 · Commercial 764 · Plotted 177.

**Recommendation for launch scope:** publish *ongoing* + *ongoing_extended* (~9.8k) as the default map layer; completed / lapsed / deregistered remain searchable but hidden by default (toggle), clearly labelled.

---

## 3. Duplicate & missing-data report

Full row-level outputs (MMR only) are in [data_quality/](data_quality/):

| File | Contents |
|---|---|
| `summary.csv` | All counts below |
| `dup_same_name_same_promoter.csv` | 178 rows / 82 groups — same normalised name + same promoter, different RERA IDs |
| `dup_same_name_same_pincode_diff_promoter.csv` | 423 rows — same name + same pincode, different promoter |
| `anomalies.csv` | Every flagged row with an `issue` column |

### 3.1 Duplicates — interpretation

`rera_id` is unique, so there are **no exact duplicate records**. The groups above are mostly **legitimate**: MahaRERA requires a separate registration per phase/wing/building, so "XYZ Phase 1 / XYZ Phase 2" or identical names in different suburbs are expected. Policy:

- **Never auto-merge** RERA registrations. Each stays a row in `rera_registrations`.
- Group them under one **project** (marketing entity) only via admin review, with the grouping recorded as `match_method = manual|rule` and a confidence score.
- Common generic names (e.g. "Aarambh", "Aditya Heights") across different promoters/pincodes are *different* projects — no grouping.

### 3.2 Missing / suspicious data (MMR)

| Issue | Rows | Handling |
|---|---|---|
| total_units blank | 12,431 | Show "Unavailable"; never estimate silently |
| ongoing status but proposed completion already passed | 166 | Show a "completion date passed — status may be outdated" flag; re-verify against registry |
| promoter_name blank | 132 | "Developer unavailable"; admin queue |
| placeholder-like names (Plot No / Survey No / Sector …) | 79 | Keep as registered name; allow admin-entered marketing name with source |
| Thane district but Panvel-area pincode (4102xx) | 47 | Likely registry classification; keep source value, derive locality from pincode + geocode; admin review |
| proposed completion earlier than original | 25 | Flag; display both dates as registered |
| pincode outside MMR ranges | 18 | Flag; do not geocode by pincode alone |
| invalid / missing pincode | 9 | Location pending |
| total_units > 3,000 | 6 | Review (some are plotted layouts / township phases) |
| completion before registration | 5 | Flag; show as registered |
| **coordinates** | **22,674 (all)** | **Every record starts as `location_pending`.** No random or centroid pins presented as project locations |

### 3.3 Import rules derived from this analysis

1. Normalise `Raigarh → Raigad` and `DHARASHIV → Dharashiv` in a mapping table, keeping the raw value.
2. Map Mumbai ward strings and "CTSO …" variants to canonical admin units via a lookup table (admin-editable).
3. Store raw snapshot rows unchanged (`raw_import_rows`) for audit; derive clean tables from them.
4. Re-imports are **diffs**: status/date changes create history rows (`registration_status_history`); verified fields are never overwritten by a lower-confidence source.

---

## 4. Geographic coverage plan

### 4.1 Hierarchy (admin-extendable)

```
Region (MMR)
└─ District            Mumbai City · Mumbai Suburban · Thane · Palghar · Raigad
   └─ Taluka / Ward     e.g. Andheri, Borivali, Kurla · Thane, Kalyan, Ambarnath · Vasai, Palghar · Panvel, Uran
      └─ Market zone    e.g. Western Suburbs, Central Suburbs, Navi Mumbai, Thane City, Vasai-Virar
         └─ Locality    e.g. Andheri West, Powai, Kharghar, Ulwe, Ghodbunder Road
            └─ Micro-market / sector (optional)  e.g. Kharghar Sector 35, Hiranandani Estate
```

Implemented as one self-referencing `geo_areas` table with a `level` column, PostGIS polygon (optional), aliases and pincode links — so admins can add new levels/areas without schema changes.

### 4.2 Navi Mumbai

Navi Mumbai is **not a revenue district**; it straddles Thane taluka (Airoli, Ghansoli, Koparkhairane, Vashi, Turbhe, Sanpada, Nerul, Belapur — pincodes 4007xx) and Raigad's Panvel/Uran talukas (Kharghar, Kamothe, Kalamboli, Taloja, Ulwe, Dronagiri — pincodes 4102xx / 4007xx). We model it as a **market zone** spanning both districts. In the CSV, ~4,900 records sit in Navi Mumbai-type pincodes (≈3,500 in Panvel taluka alone).

### 4.3 Boundary sources (to be confirmed for licence before import)

| Layer | Candidate source | Licence check |
|---|---|---|
| District / taluka | Government open data (data.gov.in, Survey of India / Bhuvan), DataMeet community boundaries | Confirm attribution terms |
| Mumbai wards | MCGM published ward maps / open data | Confirm |
| Localities / sectors | OpenStreetMap (ODbL — attribution + share-alike on the derived DB) or admin-drawn polygons | ODbL obligations documented |
| Pincodes | India Post pincode directory (open data) — point/office data, not polygons | Use for lookup, not boundaries |

### 4.4 Location strategy (no fabricated pins)

Each project carries `location_status`: `verified` (admin-confirmed on map / developer-supplied / registry coordinates) · `geocoded` (address geocoder result with confidence ≥ threshold, labelled approximate) · `pending` (not shown as a pin; listed under "location pending" for its locality). Pincode or locality centroids are **never** shown as a project pin; at most, a locality-level count bubble.

Rollout order: Phase 3 pilot on a few high-density localities (e.g. Thane West, Andheri, Kharghar), then district by district.

---

## 5. Proposed architecture (summary)

Full detail in [PROJECT_PLAN.md](../../PROJECT_PLAN.md).

```
                    ┌──────────────────────────────────────────────┐
  Browser / Mobile  │ Next.js (App Router, React, TS, Tailwind)     │  Vercel
  ───────────────►  │  • SSR/ISR SEO pages  • Map client (Mapbox)  │
                    │  • Route handlers /api/*  • Server actions   │
                    └───────┬───────────────┬──────────────┬───────┘
                            │               │              │
                   Supabase JS/SQL    Object storage   Claude API
                            │          (S3 / R2)       (AI assistant:
                    ┌───────▼────────┐                  DB-only, tool calls)
                    │ Supabase       │
                    │ Postgres +     │◄── Python data pipeline (pandas, openpyxl,
                    │ PostGIS, Auth, │    BeautifulSoup, Playwright) — imports,
                    │ RLS, Storage   │    enrichment, QA; run by GitHub Actions /
                    └────────────────┘    worker; respects robots.txt & ToS
```

Key decisions:
- **Read path:** map tiles are vector (Mapbox); project points served as GeoJSON from a PostGIS query (bbox + filters), clustered client-side; move to vector tiles (`ST_AsMVT`) if point counts exceed ~50k.
- **Write path:** admin UI + importer write to staging → review → publish. Provenance per field.
- **Auth:** Supabase Auth (email OTP / magic link; phone OTP optional) with roles: public, user, agent, editor, admin. Row-Level Security on all tables.
- **AI assistant:** retrieval via whitelisted SQL functions exposed as tools; answers must cite record IDs; refuses when data is unavailable.

---

## 6. UI wireframes

Visual language: white and `#F5F6F8` light-grey surfaces, navy `#0F1E3D` type, a single accent (teal or amber, TBD in Phase 1 design tokens), 8-px spacing grid, Inter or similar open-licence font. Status chips use colour + text (accessible).

### 6.1 Desktop — map explorer (≥1280px)

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ [Logo]  Explore  Developers  Localities  Compare(2)       [Search project/locality ⌕] [Login] │
├───────────────┬──────────────────────────────────────────────────┬───────────────────┤
│ FILTERS       │                                                  │ RESULTS  1,284    │
│ Location ▾    │                MAP (Mapbox)                       │ Sort: Relevance ▾ │
│  District     │     ( 42 )        ●                               │┌─────────────────┐│
│  Locality     │            ( 118 )      ● ●                       ││ [img] Project A ││
│ Status        │                    ┌──────────────┐               ││ Developer · Loc ││
│  ☑ Ongoing    │        ●           │ Project A     │ ← popup      ││ RERA P5170…  ✓  ││
│  ☐ Completed  │                    │ Thane West    │               ││ Poss. Dec 2027  ││
│ Type          │                    │ View · Compare│               ││ ₹ — Unavailable ││
│ Possession    │                    └──────────────┘               ││ [Compare][Enq.] ││
│ Developer     │  Layers: ☐ Metro ☐ Rail ☐ Highways ☐ Boundaries   │└─────────────────┘│
│ Price (if av.)│  [Location pending: 37 in view]                   │┌─────────────────┐│
│ Data quality  │                                     [+][-][⌖]     ││ …               ││
│ [Reset][Apply]│                                                  │└─────────────────┘│
├───────────────┴──────────────────────────────────────────────────┴───────────────────┤
│ COMPARE TRAY:  [Project A ×] [Project B ×] [ + ] [ + ]                [Compare now →] │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

### 6.2 Mobile — map explorer (≤480px)

```
┌───────────────────────────┐
│ [≡]  [⌕ Search locality…] │
│ [Filters (3)] [Layers]    │
├───────────────────────────┤
│                           │
│         FULL MAP          │
│     ( 42 )     ●          │
│          ( 118 )          │
│                       [⌖] │
│                      (WA) │ ← floating WhatsApp
├───────────────────────────┤
│ ▔▔▔ drag handle ▔▔▔        │
│ ◀ [Card: Project A ✓] ▶   │ ← bottom sheet, swipeable cards
│   Thane W · Dec 2027      │
│   [Compare] [Enquire]     │
└───────────────────────────┘
Filters open as full-height sheet with sticky [Apply (1,284)].
```

### 6.3 Project page (SEO, desktop)

```
┌──────────────────────────────────────────────────────────────────┐
│ Home › Thane › Thane West › Project A                            │
│ PROJECT A                         [Compare] [Share] [♥ Save]     │
│ by Developer X · Thane West · RERA P51700012345 ✓ (as of 14 Nov) │
├───────────────────────────────────┬──────────────────────────────┤
│ [ Media gallery — licensed only ] │ ENQUIRE                      │
│                                   │ Name / Phone / Email         │
├───────────────────────────────────┤ Interest: Brochure ▾         │
│ Key facts (each with source ⓘ)    │ ☐ Consent to contact         │
│ Status: Ongoing (extended)        │ [Send]  [WhatsApp]           │
│ Original completion: Jun 2025     ├──────────────────────────────┤
│ Revised completion: Dec 2027 ⚠    │ Location map (or "Location   │
│ Units: 240 · Type: Residential    │  pending verification")      │
│ Price: Unavailable                │                              │
│ Configurations · Amenities         │ Nearby: Metro 1.2 km …       │
│ Registration history timeline      │                              │
│ Sources & last verified ▸          │                              │
├───────────────────────────────────┴──────────────────────────────┤
│ Other projects by Developer X · Nearby projects                  │
└──────────────────────────────────────────────────────────────────┘
```

### 6.4 Compare (up to 4)

```
┌────────────┬─────────────┬─────────────┬─────────────┬─────────────┐
│            │ Project A   │ Project B   │ Project C   │  [+ Add]    │
├────────────┼─────────────┼─────────────┼─────────────┼─────────────┤
│ Developer  │ …           │ …           │ …           │             │
│ Status     │ Ongoing     │ Ongoing ext.│ Completed   │             │
│ Completion │ Dec 2027    │ Mar 2026 ⚠  │ —           │             │
│ Units      │ 240         │ Unavailable │ 88          │             │
│ Price      │ Indicative  │ Unavailable │ Unavailable │             │
│ Distances  │ Metro 1.2km │ …           │ …           │             │
│ Data conf. │ ●●●○        │ ●●○○        │ ●●●●        │             │
└────────────┴─────────────┴─────────────┴─────────────┴─────────────┘
[ Highlight differences ]  [ Share link ]  [ Download PDF ]
```

### 6.5 Admin

```
┌ Admin ───────────────────────────────────────────────────────────┐
│ Dashboard │ Projects │ Developers │ Geography │ Imports │ Media │ Enquiries │ Users │
├──────────────────────────────────────────────────────────────────┤
│ Imports › New:  [Upload .xlsx/.csv]  → Map columns → Dry-run diff │
│  + 312 new  ~ 1,044 changed  ! 47 conflicts (verified kept)      │
│  [Review conflicts]  [Publish]                                   │
│ Review queue: location pending (22,674) · missing developer (132)│
└──────────────────────────────────────────────────────────────────┘
```

---

## 7. Third-party services & indicative costs

All prices are **indicative list prices as known on 2026-11-16, in USD, excluding GST** — verify on each provider's pricing page at signup. Usage assumptions: launch-stage traffic of ~30k sessions/month.

| Service | Purpose | Free tier / pricing basis | Est. monthly at launch |
|---|---|---|---|
| **Vercel** (Pro) | Hosting Next.js, ISR, edge | ~$20 per member/month + usage | $20–60 |
| **Supabase** (Pro) | Postgres + PostGIS, Auth, RLS, Storage | ~$25/month incl. base compute; compute add-ons extra | $25–75 |
| **Mapbox GL JS** | Base map + map loads | 50,000 web map loads/month free, then per-1,000 tiered | $0–100 |
| **Mapbox Geocoding** | Address → coordinates | Temporary geocoding has a free tier but **results may not be stored**; *permanent* geocoding (storable) is billed separately — required for our use | ~$5 per 1,000 one-off for ~22.7k records ≈ $115 one-time (verify) |
| Google Geocoding / Places | Alternative geocoder | Per-request pricing with monthly free caps; **ToS restrict storing results and displaying them on non-Google maps** → not recommended as primary | — |
| OpenStreetMap / Nominatim | Boundaries, POIs, fallback geocoding | Free data (ODbL); public Nominatim limited to 1 req/s, no bulk — self-host for bulk | $0 (+ self-host server ~$20 if used) |
| **Cloudflare R2** (S3-compatible) | Media storage | ~$0.015/GB-month, no egress fees, 10 GB free | $0–10 |
| **Claude API** (Anthropic) | AI assistant over our DB | Per token. Claude Opus 5.5: $4 in / $20 out per 1M tokens · Claude Sonnet 5.5: $2 / $10 · Claude Haiku 5.5: $0.10 / $0.50 (prices as of Nov 2026) | 5,000 queries × ~6k in / 600 out ≈ **$180 (Opus 5.5)**, ≈ $90 (Sonnet 5.5), ≈ $5 (Haiku 5.5); prompt caching lowers input cost |
| **WhatsApp** | Click-to-chat (wa.me link) | Free | $0 |
| WhatsApp Business Platform (optional, later) | Automated replies / templates | Meta per-message, category-based pricing for India; needs a BSP or Cloud API + verified business | Usage-based; defer to Phase 9 |
| Email (Resend / Amazon SES) | Enquiry notifications, OTP | SES ~$0.10 per 1,000; Resend free tier then ~$20 | $0–20 |
| SMS OTP (MSG91 / Twilio etc.) | Phone login (optional) | India requires **DLT registration** of sender ID & templates; ~₹0.15–0.30 per SMS indicative | $5–30 |
| Sentry (optional) | Error monitoring | Free developer tier | $0–26 |
| GitHub | Repo, Actions CI, scheduled pipeline jobs | Free / Team $4 per user | $0–20 |

**Indicative launch run-rate:** ~$100–350/month plus a one-time geocoding spend, dominated by AI model choice and map loads. The AI model for the assistant is a cost/quality decision for the owner; the plan defaults to Claude Opus 5.5 with prompt caching and a per-user rate limit.

### Credentials needed (none are available yet — integrations will ship as interfaces with documented config)

`MAPBOX_PUBLIC_TOKEN` (URL-restricted), `MAPBOX_SECRET_TOKEN` (geocoding, server-only), `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (server-only), `S3_ENDPOINT` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_BUCKET`, `ANTHROPIC_API_KEY` (server-only), `EMAIL_API_KEY`, `SMS_API_KEY` + DLT template IDs, `WHATSAPP_NUMBER`. See [DEPLOYMENT_GUIDE.md](../../DEPLOYMENT_GUIDE.md).

---

## 8. Compliance & data-ethics constraints (binding for all phases)

- Reference sites are used only to understand features and UX. No copying of code, text, images, branding or data.
- Scraping only where robots.txt and the site's terms permit it. Requests are rate-limited and identified with a generic user agent. No CAPTCHA, login or paywall bypass. MahaRERA portal pages that are behind a CAPTCHA are **out of scope for automation**; those values come from manual verification or official data releases.
- No invented project facts, no placeholder/fake demo projects, no random coordinates. Missing means "Unavailable" or "Location pending".
- Every value carries a source, a retrieval/verification date and a confidence class: `verified` / `indicative` / `estimated` / `unavailable`.
- Lower-confidence data never auto-overwrites verified data. Conflicts go to an admin queue.
- Media is published only with rights recorded (owner, licence, permission evidence).
- Enquiry PII: explicit consent, RLS-protected, never exposed to the AI model or public APIs. Aligned with India's DPDP Act 2023.
- Secrets live server-side only and are never committed.

---

## 9. Open questions for the owner

1. **Source of the CSV:** how was it obtained, and what is its licence? It will be recorded as a `source`.
2. **Excel files:** are there Excel worksheets (prices, inventory, developer lists, media) still to share?
3. **Raigad scope:** should coverage include Panvel and Uran only, or the wider MMR Raigad talukas (Karjat, Khalapur, Pen, Alibag)?
4. **Launch scope:** is ongoing + extended (~9.8k) the right default map layer?
5. **Brand:** product name, logo, accent colour and domain.
6. **AI model budget:** Opus 5.5 (default), or a cheaper tier for the assistant.
7. **Lead routing:** who receives enquiries, and should WhatsApp go to a single number or per agent?
