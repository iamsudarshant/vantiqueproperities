# Sources: litigation, market listings, location and valuation

This page covers Agents E (litigation), F (market listings) and H (location and valuation) of `prompt/rera_enrichment_multi_agent_prompt.md`. For each source it says what is automated, what is manual and what needs a licence.

The binding rules are in `docs/DATA_SOURCES_POLICY.md` and in the `source_registry` table (migration 011):
- Never bypass a CAPTCHA or a login.
- Never scrape a site whose terms forbid it.
- Never invent a value.
- MahaRERA wins every conflict.

## Summary

| Source | `source_registry.access` | What the app does |
|---|---|---|
| eCourts (district courts) | `blocked_captcha` | Nothing is fetched. Cases come in through the litigation CSV import or the manual form. |
| Bombay High Court | `blocked_captcha` | Same as eCourts. |
| NCLT / IBBI | `manual_only` | Same as eCourts. |
| Consumer commissions (e-Daakhil / CONFONET) | `manual_only` | Same as eCourts. |
| MahaRERA complaints, orders and appeals | `manual_only` | Same as eCourts. These match by RERA number with confidence 1.0. |
| Listing portals (99acres, Housing, MagicBricks, NoBroker, SquareYards) | `policy_excluded` | Nothing is fetched. Only a **licensed feed** supplied by the owner (CSV) or a **manual entry** is accepted. Portal images are out of scope. |
| Wikidata (stations, airports) | `automated` | Already loaded into `infra_features` by `npm run geo:infra`. Used for points of interest within 2 km. |
| OpenStreetMap highways | `automated` | Already loaded into `infra_features` by `npm run geo:highways`. Used for the distance to the nearest highway. |
| OSM Overpass (schools, hospitals, malls) | `automated` | Optional: `npm run sources:location -- --with-osm`. Uses the `maps.mail.ru` and `overpass.kumi.systems` mirrors only. Tiles are cached, with at least 2.5 s between requests. Failures are recorded. |
| IGR ready reckoner (ASR) | `blocked_captcha` | Rates are entered manually or imported as a CSV transcribed from the official annual statement, with a source reference. |
| IGR Index II (registered transactions) | `blocked_captcha` | Not collected. `igr_transactions` stays empty. |

A licence is needed for:
- Bulk court data: a licensed legal-data provider, or a person searching the court sites by hand.
- Market listings: a portal or aggregator feed agreement.

No other source in this area needs one.

## Agent E: litigation

**Matching** (`apps/web/src/lib/sources/litigation-match.ts`, pure, unit-tested) follows the spec exactly:

| Evidence | `match_method` | `match_confidence` | `review_status` |
|---|---|---|---|
| MahaRERA complaint or appeal with a RERA ID that exists in `rera_registrations` | `rera_no` | 1.0 | accepted |
| Exact CIN/LLPIN, or exact legal name plus a matching registered address | `cin_or_name_address` | 0.9 | accepted |
| Exact legal name only | `legal_name` | 0.7 | accepted |
| Similar name (Jaro-Winkler ≥ 0.92 on the normalised name), or an ambiguous exact name | `fuzzy_name` | 0.4 | **pending** (review queue) |

How the rules are applied:
- **Name normalisation.** Names are upper-cased. "&" becomes "AND" and "M/s" is dropped. "PVT LTD" becomes "PRIVATE LIMITED" and LLP variants are unified. Punctuation is removed.
- **Address matching.** Two addresses match only when the pincodes are equal (if both have one) and at least 60% of the shorter address's significant words appear in the other.
- **Person names.**
  - A director's name alone is **rejected**: it never produces a litigation row.
  - Director names are used only as corroboration: the import notes when a director appears in the parties next to the company.
  - A name that looks like a person's (no organisation word), or a promoter of type `individual`, is capped at 0.4 and sent to review.
- **RERA ID on a court case.** A RERA ID alone matches only MahaRERA forums. On a court case, the RERA ID is linked only if it belongs to the promoter that the name or CIN matched.
- **Unmatched rows** are reported in the import result and are not stored, because the table requires a project or a promoter.
- **Judgment text is never stored.** Columns such as `judgment_text` or `order_text` are ignored and named in the result. Only `source_url` is kept.

**CSV columns:**
- Required: `forum` and `case_no`.
- Optional: `filing_date`, `parties`, `status`, `next_date`, `source_url`, plus at least one of `rera_id`, `promoter_legal_name` or `cin`.
- Also optional: `address`.

Forum labels are mapped to the forum enum. For example, "Bombay High Court" becomes `high_court`, "NCDRC" becomes `consumer_commission` and "MahaRERA complaint" becomes `maharera_complaint`. Dates can be `YYYY-MM-DD` or `DD/MM/YYYY`.

**Re-importing a file is idempotent.** A row is keyed on forum, case number, project and promoter. A re-import updates the fields but keeps an editor's accept or reject decision.

**Manual entry.** An editor enters the case and identifies the target with one of: a RERA ID, a CIN, a developer id (`#123`) or the exact legal name. A source link is required. The row is stored with `match_method='manual'`, confidence 1.0, and is accepted by that editor. A director's name is refused.

## Agent F: market listings

The **licensed feed CSV** has these columns: `portal, listing_url, rera_no, config_label, carpet_sqft_claimed, price_min, price_max, price_per_sqft, possession_claimed, amenities`. Amenities are separated by `|` or `;`.

Import rules:
- An **admin** imports the feed. They must give a licence or agreement reference, which is stored on every row in `market_listings.licence_ref`, and tick a confirmation.
- A row is accepted only if `rera_no` is a registration. This applies the spec's "the listing shows the same RERA number" rule, and the row gets `rera_verified_on_page = 1`.
- Accepted rows get `source_kind = 'licensed_feed'`.
- Rows are upserted on (registration, portal, URL, configuration).
- Editors can add single listings by hand, with `source_kind = 'manual'`. The listing URL is required.

**Comparison** with `rera_unit_types` (`market-compare.ts`, pure, tested) logs these to `conflict_log` with entity `project` and entity id = RERA ID. Side A is always `maharera`.
- **Carpet area** more than 5% away from the nearest MahaRERA carpet area of the same configuration. The field is `unit_type.carpet_area_sqft[2BHK]`.
- **A configuration MahaRERA does not list**, for example a 3 BHK advertised when the filing has only 1 and 2 BHK. The field is `unit_type.config[3BHK]`.
- **A possession claim** more than one month from the MahaRERA proposed completion date. The field is `proposed_completion`.

Identical conflicts are logged only once. Registry values are never changed. The conflict stays open until an editor resolves it.

## Agent H: location and valuation

`npm run sources:location` does three things.

1. **Coordinates.** It reads coordinates from `rera_project_details.latitude/longitude` (the MahaRERA filing), or else from an approved `projects.lat/lng`. Projects whose location is still pending are skipped.
2. **Points of interest within 2 km**, written to `location_context`:
   - Rail stations, metro stations and airports: `ST_Distance_Sphere` against points in `infra_features`. Only stations with status operational or under construction are included, and under-construction ones are labelled.
   - Highways: MariaDB 10.4's `ST_Distance_Sphere` accepts points only. The script selects highway lines whose bounding box touches the 2 km box (spatial index), then computes the exact point-to-polyline distance in JS. It keeps the nearest distance per road name and ref.
   - With `--with-osm`: schools, hospitals and malls from Overpass. If a tile fails, those projects get infrastructure points only and a `pipeline_jobs` row with `source='osm'`, `status='failed'`, `error_code='overpass_unavailable'`. Partial OSM data is never written as if it were complete.
   - Re-runs replace only the rows from the sources checked in that run.
3. **Coordinate validation.**
   - The point must lie inside the district polygon (`geo_boundaries`) of the registration's district and of the pincode's district.
   - A failure is logged to `conflict_log` with entity `project`, field `location`, and `source_a` = `maharera:district` or `pincode:NNNNNN`.
   - A check is made only when that district has a polygon on file.

Every task is recorded in `pipeline_jobs` (phase 5, agent H): `done` or `not_found`, with the sources checked.

**Ready reckoner:**
- Entry is by CSV import or manual form at `/admin/data-imports`.
- Columns: `year, district, taluka, village, zone, rate_per_sqm, source_ref`.
- A village or a zone is required, and so is a source reference (the publication and page).
- Rates are upserted on (year, district, taluka, village, zone).

## Admin pages

- `/admin/data-imports` (editor; the feed import is admin-only):
  - source access table
  - litigation CSV import and manual case form
  - licensed feed import and manual listing form
  - ready-reckoner CSV import and manual form
  - recent activity
  - Every CSV import has a dry run that writes nothing.
- `/admin/review` (editor) has three tabs:
  - **Litigation**: matches below 0.7, with accept or reject (a note is required to reject).
  - **Conflicts**: open `conflict_log` rows, resolved as `maharera_wins`, `accepted_b` or `dismissed`. A note is required unless MahaRERA wins.
  - **Location**: the coordinate validation flags.

Every action writes `audit_log` (`sources.*` actions).

## Commands

```bash
cd apps/web
npm run sources:location                       # POIs + validation for every located registration
npm run sources:location -- --with-osm --max-minutes=10
npm run sources:import -- --kind=litigation --file=cases.csv            # dry run
npm run sources:import -- --kind=litigation --file=cases.csv --commit
npm run sources:import -- --kind=listings --file=feed.csv --licence=AGR-2026-01 --commit
npm run sources:import -- --kind=ready-reckoner --file=asr-2025.csv --commit
SOURCES_TEST_DATABASE_URL=mysql://root@127.0.0.1:3306/vpapp_sources_test npx vitest run src/lib/sources
```

## Status (2026-11-17)

- `vpapp_mmr`: 0 of 22,674 registrations have coordinates, so `sources:location` computed nothing. It will run once pins are approved in Location review, or once `rera_project_details` lat/long are captured.
- `infra_features` holds:
  - 82 metro stations
  - 174 rail stations
  - 4 airports
  - no highway lines yet (run `npm run geo:highways`)
- Overpass on 2026-11-17: `maps.mail.ru` answered 504, and `overpass.kumi.systems` timed out after 100 s twice. The OSM part failed and was recorded as failed. Re-run later; tiles are cached once fetched.
