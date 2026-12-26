# Enrichment: official developer websites and address geocoding (Phase 8)

This document covers how facts get from a developer's **official** website, or from an address, to a project, always through an editor's review. It applies [DATA_SOURCES_POLICY.md](DATA_SOURCES_POLICY.md), which is binding.

## Rules
- **Official sites only.** An admin adds each site by hand, with evidence that it is the developer's own site. Listing portals, aggregators, search engines, social networks and the MahaRERA portal are refused in code (`BLOCKED_HOSTS` in `lib/enrich/sites.ts`).
- **robots.txt is honoured for every request, including each redirect hop.**
  - Status handling:

    | robots.txt response | Treated as |
    |---|---|
    | 404 / 410 (other 4xx) | allow all |
    | 401 / 403 / 429 / 5xx / network error / off-site redirect | **disallow all** |

  - Group selection: our product token `mmr-property-map`, else `User-agent: *`.
  - Matching: longest match wins; Allow wins a tie. `*` and `$` are supported.
  - `Crawl-delay` is honoured; a site asking for more than 60 s is skipped.
- **Politeness:**
  - User-Agent `MMR-Property-Map/0.1 (open-data research)`.
  - At least 5 s between requests to one host.
  - 15 s timeout per request; 2 MB maximum page size; HTML only (XML only for sitemaps).
  - No cookies, logins, forms or CAPTCHA handling.
- **Bounded crawl:**
  - Same site only (`www.` ignored).
  - Query strings and fragments dropped.
  - At most 30 pages per site; 10 pages and 75 s from the admin page.
  - Only project-looking paths, such as `/projects/…` or `/residential/…`, or a MMR locality name. Blog, careers, contact, investor, PDF and image paths are skipped.
  - Seeds: the start page, plus project URLs from at most 3 sitemap documents listed in robots.txt.
- **Facts only.**
  - What is extracted:
    - JSON-LD address, coordinates and offers;
    - RERA IDs;
    - "N BHK" with **carpet** area in sq ft. Built-up and saleable areas are ignored.
    - Prices in ₹ lakh / crore.
  - Each fact keeps the exact excerpt it came from, as evidence for the editor. Excerpts are admin-only and never published.
  - Marketing copy and images are ignored.
- **Matching** (`lib/enrich/match.ts`). Facts from a page attach to a project only when one of these holds:
  1. The page shows RERA ID(s) that exist in `rera_registrations`, and all of them belong to **one** project. A page with IDs from several projects (a listing page), or only unknown IDs (e.g. outside MMR), is discarded.
  2. The page shows **no** RERA ID, and one of its names exactly equals, after normalisation (A–Z/0–9 only), the name of exactly one project of the promoter entities linked to the site.
     - Names are read from JSON-LD names, `og:title`, `<h1>` and the first segment of `<title>`.
     - The site label's brand prefix may be stripped ("Oberoi Esquire" → "Esquire").
     - Names shorter than 5 characters never match.

  Everything else is discarded.
- **Nothing goes public without approval. Lower confidence never replaces verified data.**

## Tables (migration `010_enrichment_sites_facts.sql`)
| Table | Purpose |
|---|---|
| `developer_sites` | Official site: URL, host (unique), label, `official_evidence`, status `approved`/`disabled`, robots result (`robots_allowed`, `robots_crawl_delay_s`, `robots_note`, `robots_checked_at`), last crawl summary |
| `developer_site_entities` | Promoter legal entities (`developers`) linked to a site, used for name matching only |
| `fact_candidates` | Each matched fact has: `kind` (address / configuration / price / location / rera_link), `value_json`, `evidence_snippet`, `source_url`, `retrieved_at`, confidence `indicative`, `match_method`, `matched_rera_id`, status, reviewer. Unique per project + `sha256(kind, value, url)`, so re-crawls do not duplicate |
| `sources` | New rows: `developer_site` (indicative) and `nominatim` (geocoder, ODbL) |

Each crawl is also logged in `enrichment_jobs` (kind `developer_site`) and in `audit_log` (`enrichment.crawl`).

## Review flow (Admin → Enrichment, `/admin/enrichment`)
1. **Admin** adds a site: URL, brand name, evidence, and optionally a promoter entity (RERA ID / exact legal name / developer id). More entities can be linked later.
2. **Editor** clicks **Check robots.txt** and sees the verdict and note, then **Crawl now** (bounded; for full runs, use `npm run enrich:sites`).
3. Facts appear under **Fact review**. Each shows the value, the evidence excerpt, a source link, the retrieval date and how it was matched.
4. **Approve** applies these rules. Each runs in one transaction and writes `audit_log` `enrichment.approve_fact`:

   | Kind | What approval does |
   |---|---|
   | address | Sets `projects.address` + a `field_provenance` row (indicative, `source_ref` = page URL, `retrieved_at` = crawl time, `verified_by` = approver). **Refused** if the current address provenance is `verified`, or if an address exists without provenance |
   | configuration | Inserts a `project_configurations` row (indicative, `source_id` = developer_site, `source_ref` = URL), then refreshes the project's price range (same SQL as `refreshPrice` in `admin-projects.ts`). **Refused** if a verified row with the same label exists, or if the exact row from the same page is already recorded |
   | price | A configuration row labelled "Price range". **Refused** if the project has verified prices |
   | location | Creates a `location_candidates` row (method `geocoder`, score 0.60, `source_ref` = URL). It then appears in **Admin → Location review**. `projects.lat/lng` are never written here. **Refused** if the project's location is verified, or if the point is outside the MMR envelope or the district boundary |
   | rera_link | Adds a `field_provenance` row `official_page` (indicative) recording that this URL is the project's official page |

5. **Reject** records the reviewer and an optional note, and writes `audit_log` `enrichment.reject_fact`.

**Permissions:**

| Who | Can do |
|---|---|
| Editors | View the page, check robots.txt, crawl, approve and reject |
| Admins only | Add, link, unlink, disable and remove sites |

## Address geocoding (`npm run enrich:geocode`)
- **Which projects:** `location_status = 'pending'` with a non-empty `projects.address` (editor-entered or approved from a site) and a district.
- **Query:** address + pincode + "Maharashtra, India".
- **Request:** Nominatim with `countrycodes=in`, `format=jsonv2`, `addressdetails=1`, `limit=5`.
  - At most 1 request/second.
  - Responses are cached in `data/raw/nominatim-geocode/` (sha256 of the query).
  - It stops at the first 403/429.
- **Accepted only if:**
  - the point is inside the MMR envelope **and** inside the project's district polygon (`geo_boundaries`, JS `pointInPolygon` from `osm-match.ts`);
  - the result is street level or finer. Suburb, neighbourhood, locality, city, postcode and boundary results are dropped.
- **Score:**
  - Base by type: building/house 0.75, named estate/premises 0.65, street 0.50.
  - Postcode: +0.05 if it matches, −0.20 if it differs.
  - −0.05 when Nominatim returned several hits.
  - **Capped at 0.80**, so geocoder candidates never qualify for Location review's bulk approval (≥ 0.85).
- **Output:** `location_candidates` rows (method `geocoder`, source `nominatim`, `source_ref` = `https://www.openstreetmap.org/<type>/<id>`).
  - Evidence includes the display name, so the existing review UI can show it.
- **Options:** `--limit N` (default 200), `--dry-run`, `--refetch`.

## Commands
```bash
npm run enrich:sites                      # all enabled sites, ≤ 30 pages each
npm run enrich:sites -- --site 3 --max-pages 10
npm run enrich:sites -- --robots-only     # only (re)check robots.txt
npm run enrich:geocode -- --limit 50 --dry-run
```

## Tests
- `src/lib/enrich/*.test.ts`:
  - robots parser (27 cases);
  - extractor on inline HTML fixtures;
  - matching;
  - fetcher/crawler with a fake network and clock (politeness delay, Crawl-delay, robots on redirects, size and type limits, the 30-page cap, time budget);
  - geocode scoring and the cache/rate limit.
- `enrich.integration.test.ts` runs with `TEST_DATABASE_URL`. It covers site registry → fake crawl → queue → each approve rule and reject.

```bash
TEST_DATABASE_URL=mysql://root@127.0.0.1:3306/vpapp_mmr_test npx vitest run src/lib/enrich
```

## Live check (2026-11-16)
Each check was a single robots.txt request. No pages were crawled.

| Site | Response | Verdict |
|---|---|---|
| `https://www.godrejproperties.com/robots.txt` | 200 | **Allowed** for `User-agent: *`. 7 Disallow rules (`/admin/`, `/*?page=`, `/*?city=`, `/login*`, …), no Crawl-delay, 1 sitemap |
| `https://www.oberoirealty.com/robots.txt` | **403** to our User-Agent | Treated as **disallow all**, so the site would be skipped |

No site has been added to the registry. The owner adds official sites with evidence.
