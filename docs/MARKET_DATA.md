# Market data: prices, configurations, carpet areas

Owner request (2026-11-17): per project, show the **price (from–to)**, the **configurations with carpet areas** (e.g. 1 BHK 450–520 sq ft) and **photos**. Named sources: housiey.com, housing.com, mumbaipropertyexchange.com, "etc." (99acres, MagicBricks, NoBroker, Square Yards, PropTiger, Makaan).

This document records what each source allows and what the app does with it. It applies the binding rules in [DATA_SOURCES_POLICY.md](DATA_SOURCES_POLICY.md):
- respect robots.txt and terms of service;
- no CAPTCHA, login or paywall bypass;
- never invent data;
- keep the source URL, date and confidence on every record;
- never replace verified data with lower-confidence data;
- never republish media without rights.

> **Owner decisions, 2026-11-17** (relayed by the project lead):
> 1. **Housiey data is shown publicly**, including **automated** reads, as the lowest-ranked public price: verified > developer-published > cited manual > Housiey automated. It is labelled "Housiey, checked <date>" with a link to the Housiey page. MPE automated reads stay internal. Portal photos are never shown.
> 2. **Sales agents may save market entries** in Admin → Market. Withdrawing an entry stays editor+. Every action is audit-logged.
> 3. Licences (§7 Q1) are still open. MagicBricks, NoBroker, PropTiger, 99acres and Housing.com entries stay internal.
>
> Recorded in `source_registry.portal_housiey` (migration `020_market_portal_public.sql`) and in `lib/market/sources.ts` (`automatedPublic`).

> **Owner permission, 2026-12-17** ("go ahead i have all the permission"): the owner states they hold permission to use **Mumbai Property Exchange** data in this application, including prices, locations, photos and videos. Since then:
> - MPE automated reads are **public**, labelled "Mumbai Property Exchange, checked <date>" and ranked like Housiey's (below verified, developer-published and cited manual prices).
> - MPE pages also add **map pins** (JSON-LD `GeoCoordinates`, method `portal_listing`, score 0.75, applied by `npm run locations:auto-approve` as "Location indicative"; a point shared by several projects scores 0.4 and is never auto-applied), and fill **empty** address / PIN code / total-units fields, with `field_provenance` source `portal_mpe`.
> - The project's own **photos, floor plans, videos (MP4) and PDFs** are imported by `npm run mpe:media` with rights `licensed`, rights holder "Mumbai Property Exchange", the attestation as licence, and the page as evidence. YouTube videos are added as embeds. Files go through the staff upload pipeline (WebP compression, EXIF/GPS stripped, ffmpeg video compression).
> - MMR projects MPE lists under a MahaRERA number we do not hold go to **Admin → Market → New projects seen on Mumbai Property Exchange** (`market_new_projects`, migration 043) for a draft or a dismissal.
> - Collection stays polite: robots.txt, one request per ≥ 10 s, stop at the first HTTP 429. MPE still answers 429 after about 40 requests (checked again 2026-12-17), so `bash apps/web/scripts/mpe-drip.sh` runs one batch an hour, pages first, then media, resuming from the cache (log: `data/raw/market/mpe-drip.log`). A data export or an allow-listed client from MPE would remove the wait.
>
> Recorded in `source_registry.portal_mpe` and `sources.portal_mpe` (migrations 043–045) and `lib/market/sources.ts`.

## 1. Compliance audit (2026-11-17)

**Method.**
- Each site's `robots.txt` and terms page were fetched once with the generic User-Agent `MMR-Property-Map/0.1 (open-data research)`. No other User-Agent was tried, and nothing personal was sent.
- A block (403 / 406) was **not** worked around. It is recorded as "disallow all", the same rule as `lib/enrich/fetcher.ts`.
- Terms were read in full and searched for robot / spider / scrape / crawl / automated / data mining / extract / reproduce / copyright / image.
- Re-check robots.txt with `npm run market:audit`. That script does not change any access level. Terms need a human re-read.

### Summary

| Site | robots.txt (`User-agent: *`) on project pages | Terms on automated access | Terms on reproduction / images | Public API / feed | **Verdict** (`source_registry`) |
|---|---|---|---|---|---|
| **housiey.com** | **Allowed**: `/projects/<slug>` (only `/project/`, `/proj/`, `/api/`, `/admin/` … are disallowed) | No terms of use published: only `/disclaimer` and `/privacy-policy`, neither restricts access | Nothing on reproduction; robots.txt carries `Content-Signal: search=yes, ai-input=yes, ai-train=no, use=reference` | None published | **automated** (`portal_housiey`): facts only, internal |
| **mumbaipropertyexchange.com** | **Allowed**: `/project/<slug>/<id>` (disallowed: `/admin/`, `/api/`, `/images/`, `/asset/`, `/filter`, `/search$`) | `/about/terms` and `/disclaimer`: no restriction on automated access | "© 1995–2026 Mumbai Property Exchange. All rights reserved."; prices "indicative … please don't rely on them" | None published | **automated** (`portal_mpe`): facts only, internal. **Answered HTTP 429 after 41 pages at 1 request / 5 s; respected (see §4)** |
| **magicbricks.com** | Mostly allowed (`/propertyDetails/viewProject`, `/property/` disallowed) | **Prohibited** (quote A) | IP claimed in listings (quote B) | None public | **manual_only**, internal reference |
| **nobroker.in** | Allowed except `/api/*`, `/property/listing/` … | No explicit robot clause, but redistribution and competing use are **prohibited** (quote C) | Users keep rights in their own photos; no right to republish | None public | **manual_only**, internal reference |
| **proptiger.com** | **Disallowed**: `/project/*`, `/listing/*`, `/builder/*`, `/projects-in-*` | — | **"Don't reproduce, redistribute, or transmit it"**; all content incl. images and data is copyright (quote D) | None public | **manual_only**, internal reference |
| **squareyards.com** | Allowed except `/gallery/*`, `/compare*`, `/p/*` … | **Prohibited, including manual equivalents** (quote E) | Copying **any** information prohibited (quote E) | None public | **policy_excluded**: not used at all |
| **99acres.com** | **403 "Access Denied"** to robots.txt itself, so disallow all | Terms page also 403; not readable without a bypass | not readable | None public | **manual_only**, internal reference |
| **housing.com** | **406 "Security Alert"** bot wall on robots.txt, so disallow all | Terms page also 406; not readable | not readable | None public | **manual_only**, internal reference |
| **makaan.com** | Redirects to housing.com, same 406 | not readable | not readable | None public | **manual_only**, internal reference |

"Internal reference" means staff may read the page in a normal browser and record facts with the URL. Those entries are kept for staff (QA, conflict checks against MahaRERA) and are **not displayed publicly**, because the terms forbid reproducing or redistributing the content, or could not be read.

### Exact clauses

**A. MagicBricks.** Terms, https://property.magicbricks.com/terms/terms.html:
> "Use of automated software to extract or download data from the Site is prohibited without prior written consent."

> "Uploading or transmitting viruses, malware, or malicious code; attempting unauthorized access to systems, networks, or the Site; or using bots, scrapers, or similar tools without permission is strictly prohibited."

> "User shall not print, download, delete, amend, or misuse data posted by others, nor shall they use third-party data without consent except for lawful transactions."

**B. MagicBricks.** Same page, §XI "Intellectual Property Rights And Data Usage":
> "All intellectual property rights in the Site, Services, property listings, User data, and all related content remain the sole and exclusive property of Magicbricks."

> "No part of Magicbricks' proprietary content—names, marks, designs, graphics, or creative elements—may be used or reproduced without explicit written consent."

**C. NoBroker.** Terms, https://www.nobroker.in/terms-and-condition. Users warrant they shall not:
> "(vii) license, sublicense, sell, resell, transfer, assign, distribute or otherwise commercially exploit or make available to any third party the Service or any content contained in or made available through the Service in any way;"

> "(ix) create internet "links" to the Site or "frame" or "mirror" any Content on any other server or wireless or internet-based device;"

> "(x) reverse engineer or access the Service in order to (a) build a product competitive with the Service, (b) build a product using ideas, features, functions or graphics similar to those of the Service, or (c) copy any ideas, features, functions or graphics contained in the Service."

On photos:
> "NoBroker does not claim any ownership rights in the text, files, images including photos … that the Users submit or publish on the Site."

The rights stay with the uploader, so they are not ours to republish.

**D. PropTiger.** User agreement, https://www.proptiger.com/user-agreement:
> "By accessing this site, you agree all proprietary rights (statutory or otherwise) in the info stay with PropTiger.com. Don't reproduce, redistribute, or transmit it—that breaches these terms."

> "Copyright and Trademark Policy: All content (text, graphics, logos, icons, images, clips, downloads, data, software) is owned by the Company/content suppliers, protected by copyright."

**E. Square Yards.** Terms, https://www.squareyards.com/terms, §10 "User Obligations":
> "a) is bound not to cut, copy, distribute, modify, recreate, reverse engineer, distribute, disseminate, post, publish or create derivative works from, transfer, or sell any information or software obtained from the Website. … unlimited or wholesale reproduction, copying of the content for commercial or non-commercial purposes and unwarranted modification of data and information contained on the Website is expressly prohibited."

> "b) agrees not to access (or attempt to access) the Website … by any means other than through the interface provided by the Website. The use of deep-link, robot, spider or other automatic device, program, algorithm or methodology, or any similar or equivalent manual process, to access, acquire, copy or monitor any portion of the Website or its content … will lead to suspension or termination of the User's access to the Website & initiation of legal proceedings"

Also, from the "Square Connect" terms on the same page:
> "user shall not engage in or use any data mining, robots, scraping or similar data gathering or extraction methods."

**F. Mumbai Property Exchange.** Terms, https://www.mumbaipropertyexchange.com/about/terms. This is the full operative text:
> "By accessing and using mumbaipropertyexchange.com, you agree to comply with these terms. All property information is provided in good faith and for informational purposes only. Mumbai Property Exchange does not guarantee the accuracy of listing data and recommends independent verification before making any property decisions."

Disclaimer, https://www.mumbaipropertyexchange.com/disclaimer:
> "All property listings, prices, specifications, floor plans, images, and other details displayed on this Website are provided by property owners, builders, or third-party sources."

Neither page restricts automated access. Images are third-party, so we never take them.

**G. Housiey.** No terms of use page exists. The sitemap's static pages are home, about-us, contact-us, careers, disclaimer, privacy-policy, reels and Sitemap. The disclaimer (https://housiey.com/disclaimer) covers accuracy and liability only:
> "Anything provided on this site is only for your reference …"

robots.txt explicitly allows `User-agent: *` on `/` with project paths `/projects/…`. It also declares `Content-Signal: … ai-train=no, use=reference`. We do not train on anything, and we use only facts, as reference.

**H. 99acres / Housing.com / Makaan.**
- 99acres: `https://www.99acres.com/robots.txt` returned `403 Access Denied` (Akamai), and so did `/load/Company/termsconditions`.
- Housing.com: `https://housing.com/robots.txt` and `/terms` returned `406` with a "Security Alert" page. makaan.com redirects to housing.com and gets the same answer.

A site that refuses robots.txt to a generic client is treated as "disallow all". Their terms could not be read without circumventing the block, which the rules forbid.

### Images

Every portal either claims copyright in images (MagicBricks, PropTiger, Square Yards) or says images belong to builders, owners or third parties (MPE, NoBroker).
- **No portal image is downloaded, linked or displayed.** The adapters never read image URLs.
- Developer-site images go only through the existing rights workflow (`docs/ASSETS.md`): stored as `official_builder` with `display_approved = 0`, until an editor records the permission and approves. Nothing was rights-cleared by this work.

## 2. What is automated

### Housiey and Mumbai Property Exchange (`lib/market/collect.ts`, `npm run market:collect`)
- **Politeness:**
  - `lib/enrich/fetcher.ts` `PoliteFetcher` unchanged: robots.txt checked for every URL and every redirect hop;
  - ≥ 5 s between requests per host (stricter than 1 request / 2–3 s), or longer if Crawl-delay says so;
  - 15 s timeout; HTML/XML only; SSRF guard.
- **Seeds:** the sitemap listed in each site's robots.txt.
  - Housiey `projects-mumbai.xml`: 1,723 MMR project URLs.
  - MPE `sitemap-projects.xml`: 8,427 project URLs. MPE lists legacy pre-RERA buildings first, so use `--newest-first`.
- **Cache:** every page and sitemap goes to `data/raw/market/<source>/` (pages 14 days, sitemaps 1 day). Re-runs and parser fixes cost no requests.
- **Circuit breaker:** **3 consecutive 403/429 answers stop the run.**
- **Extraction (facts only, `lib/market/adapters.ts`):**
  - Housiey: JSON-LD `RealEstateListing`:
    - `offers` low/high price;
    - `floorSize` min/max;
    - `additionalProperty` "RERA Number", "RERA Possession" (preferred), "Target Possession".
    - FAQ answers: per-BHK carpet areas and all-inclusive prices.
  - MPE: JSON-LD `ApartmentComplex`:
    - `additionalProperty` "MahaRERA", "Possession", "Lifecycle";
    - `accommodationFloorPlan`: per-BHK carpet ranges;
    - the stated project price "priced ₹X as on <date>".
    - Rents, resale asks, per-sq-ft rates and sold-out projects give **no** price.
  - Each value keeps a ≤ 200-character excerpt as admin-only evidence. Text and images are not copied.
- **Matching** (`lib/market/match.ts`):
  1. RERA number on the page: all known IDs must belong to one project. If the page shows an unknown RERA ID, it is skipped; there is no name fallback.
  2. No RERA ID: exact normalised name **and** locality/pincode **and** developer token overlap (score ≥ 0.9), with exactly one candidate.

  Anything else is skipped and counted by reason.
- **Storage:** `market_listings` with these values:
  - `source_kind='automated'`, `confidence='portal_claim'`, `extraction_method='html_jsonld'`;
  - `display_public=1` for Housiey (owner decision), `0` for MPE. `npm run market:refresh` re-syncs this from the policy;
  - `rera_verified_on_page`, `match_method` and `match_score`;
  - `listing_url`, `fetched_at`, `observed_on` (the date the page states);
  - `evidence_json`.

  Re-collection replaces only the automated rows of that same page URL. Manual, licensed and verified data are never touched.
- **Public only for Housiey.** Housiey reads may be the public price when nothing stronger exists (basis `portal_listed`). MPE reads stay internal. Staff see every row in Admin → Market and can use one as the starting point of a manual entry, after re-checking the page.

### Developer official websites (preferred legitimate source)
This reuses `lib/enrich` unchanged (docs/ENRICHMENT.md):
- An admin registers a site with evidence that it is official.
- The crawler extracts "N BHK + carpet sq ft" and "₹ lakh/crore" prices into `fact_candidates`.
- An editor approves them into `project_configurations` (source `developer_site`, confidence `indicative`).

The market layer treats those rows as **`developer_claim`** and labels them **"Developer-published price, <date>"**. No developer site is registered yet (the owner adds them), so this source has produced 0 rows so far.

## 3. Manual capture: Admin → Market (`/admin/market`, agent and above; withdraw: editor and above)

**Project picker:** search by name, MahaRERA number or `#id`.

**Form fields:**
- source site (required);
- **source URL (required)**;
- date read;
- price from / to, typed as shown on the page (`85 L`, `1.25 Cr`, `12500000`);
- price basis (all-inclusive / base / not stated);
- price on request;
- possession;
- up to 8 configurations: type, carpet from/to in sq ft **or sq m** (converted), and price from/to;
- notes;
- "page shows the MahaRERA number";
- a required confirmation that the person read the page and copied no text or images.

**Policy enforced in code** (`lib/market/sources.ts`):
- The URL must be on the chosen source's host.
- Developer/"other" entries may not cite a portal host.
- **Square Yards is refused**, because its terms ban even an equivalent manual process.
- Confidence comes from the source:
  - MahaRERA: `verified`;
  - developer site or brochure: `developer_claim`;
  - portal: `manual_cited`.
- `display_public` is set only for sources whose terms allow it:
  - developer site, developer document, MahaRERA, Housiey, MPE.

  MagicBricks, NoBroker, PropTiger, 99acres, Housing.com, Makaan and "other" are internal only.

**What a save writes** (one transaction):
- `market_listings` rows: a summary row plus one row per configuration, sharing an `entry_group`, with `extraction_method='manual'`, `entered_by`, `observed_on` and `listing_url`;
- `audit_log` `market.manual_entry`, which identifies the actor;
- carpet, configuration and possession differences against MahaRERA unit types, logged to `conflict_log` (existing `compareAndLog`);
- a refresh of the public price.

**Withdraw** removes an entry made by mistake. The removed rows are kept in `audit_log` (`market.manual_withdraw`).

## 4. Public display

`lib/market/best.ts` picks the best public price per project. Only these bases qualify, strongest first:

| Basis | Comes from | Label |
|---|---|---|
| `verified` | staff configuration rows marked verified (e.g. MahaRERA documents), or a manual MahaRERA entry | "Verified price, 12 Nov 2026" |
| `developer_claim` | approved developer-site facts, or a manual developer-site/brochure entry | "Developer-published price, 12 Nov 2026" |
| `staff_cited` / `manual_cited` | other staff configuration rows with a source, or a public manual entry (Housiey / MPE) | "Price from cited source, …" / "Housiey, checked 17 Nov 2026" |
| `portal_listed` | **automated** Housiey read (owner decision 2026-11-17) | "Housiey, checked 17 Nov 2026", linked to the Housiey page |

Selection rules:
- A stronger basis always beats a newer weaker one.
- Within a basis, the newest source reading wins.
- Automated reads of other portals (MPE) and internal-only portals are never candidates.

**Where it shows:**
- **Project page** (`components/profile/MarketConfigurations.tsx`, "Price & configurations"):
  - headline price with label, source link and all-inclusive note, or "Price on request";
  - per-configuration carpet and price rows, each with its source and date;
  - carpet areas as filed with MahaRERA (`rera_unit_types`) when captured;
  - stated possession, with a note that the MahaRERA date is binding.

  The hero "Price" stat and the key-facts row use the same price and label.
- **Map card:** `mapPoints()` in `lib/projects.ts` keeps `priceMin` / `priceConf` (now the best public price) and **adds** `priceMax`, `priceBasis`, `priceLabel` and `priceAsOf`.
  - These are read from the `project_public_price` cache (migration 018).
  - The cache is used only while its snapshot still equals `projects.price_min_inr`. Otherwise the legacy `projects.*` price is used.
  - Run `npm run market:refresh` after approving enrichment prices.

**Photos:** none from portals (see §1).

## 5. Status (2026-11-17)

| Source | Pages | Matched to our projects | With price | With carpet configurations | Notes |
|---|---|---|---|---|---|
| Housiey (automated) | 400 of 1,723 sitemap URLs (sitemap order), 399 fetched, 0 failed, 2,007 s | **326** (324 by RERA on page, 2 by name + locality + developer) | 326 | 326 | Skipped 74: 36 no name+locality+developer match, 33 pages whose RERA IDs span 2–7 of our projects (multi-phase pages), 5 RERA IDs not in our registry. Remaining 1,323 URLs: `--offset 400`. |
| MPE (automated) | 44 requested, 41 fetched; retry ~45 min later refused at once | 1 (possession only) | 0 | 0 | The first sitemap URLs are legacy pre-RERA buildings with no facts. **HTTP 429 after 41 pages** at 1 request / 5 s, and again on the retry. A slow retry at 17:38 IST (1 page per 45 s, max 40 pages, stop on the first refusal) got **429 on the first page**. Collection is **paused** (noted in `source_registry.portal_mpe`). Retry only in small `--newest-first` batches days apart, or ask MPE for permission or a feed |
| Developer sites | 0 sites registered | 0 | 0 | 0 | Owner to add official sites in Admin → Enrichment |
| Manual entries | 0 | 0 | 0 | 0 | Staff start with Admin → Market |

**Public prices after the owner decision** (`npm run market:refresh` at 17:38 IST, while the second Housiey run was still in progress): **732 projects** (20 of them located on the map), all with basis `portal_listed`, labelled "Housiey, checked 17 Nov 2026". Developer-published and manual prices will outrank them as they arrive. A second Housiey run (`--offset 400 --max-pages 1400`, started by the lead) is in progress; run `npm run market:refresh` when it ends.

Caveat for reviewers: Housiey's page-level `offers` range and its per-BHK FAQ prices can differ, e.g. a sold-out 1 BHK at ₹85 L against offers from ₹1.22 Cr. Rows from one page are combined, so the public range can start at a sold-out unit's price. Staff can override it with a cited manual or developer entry, which outranks the automated read.

## 6. Files and commands

- Migration `db/migrations/020_market_portal_public.sql`: `portal_listed` basis, Housiey rows made public, and the owner decision recorded in `source_registry`.
- Migration `db/migrations/018_market.sql`:
  - `market_listings` provenance columns, and `source_kind` gains `automated`;
  - `project_public_price`;
  - 9 `source_registry` portal rows.
- Library `apps/web/src/lib/market/`:

  | File | Contents |
  |---|---|
  | `parse.ts` | price, area, configuration and possession parsers |
  | `sources.ts` | per-source policy |
  | `adapters.ts` | Housiey / MPE extractors |
  | `match.ts` | page → project matching |
  | `best.ts` | public price selection |
  | `collect.ts` | the automated run |
  | `store.ts` | DB access |
  | `form.ts` | manual-form constants |

- Admin page: `apps/web/src/app/admin/market/` (page, actions, forms).
- Project page section: `apps/web/src/components/profile/MarketConfigurations.tsx`, used by `app/projects/[slug]/page.tsx`.

```bash
npm run market:collect -- --source housiey --max-pages 200            # ≥ 5 s per request; cached
npm run market:collect -- --source mpe --newest-first --max-pages 40   # small batches; stops on 429
npm run market:collect -- --source housiey --url https://housiey.com/projects/<slug> --dry-run
npm run market:refresh                                                # recompute public prices (map cache)
npm run market:audit                                                  # re-check robots.txt of every source
npx vitest run src/lib/market                                         # parser / adapter / matching / policy tests
```

## 7. Open questions for the owner

1. **Licences.** Do you hold a licence, data agreement or partnership with any portal (99acres, MagicBricks, Housing.com, NoBroker, PropTiger, Square Yards, Housiey, MPE)?
   - A licensed CSV/API feed can be imported today at `/admin/data-imports` (`licensed_only` path, licence reference stored on every row).
   - Its display rights would follow the agreement.
2. **Display of internal-only portals.** Manual entries citing MagicBricks, NoBroker, PropTiger, 99acres or Housing.com are stored but not shown, because their terms forbid reproduction or could not be read. Confirm this, or obtain written permission.
3. ~~Housiey / MPE automated data~~ **Decided 2026-11-17:** Housiey is public, including automated reads (lowest rank). MPE automated reads stay internal.
4. **Developer sites.** Please add the official sites of the developers you care about most, with evidence, in Admin → Enrichment. That is the main route to "Developer-published price".
5. ~~Who captures~~ **Decided 2026-11-17:** agents may save entries; withdrawing stays editor+.
