# GEO VERIFY: multi-source project pins

This pipeline finds real coordinates for registry projects from permitted free sources. It cross-checks each pin before writing it to `location_candidates`. The owner decided on 2026-11-17 that pins go live without manual review. `npm run locations:auto-approve` then applies every single-candidate project with a score of 0.70 or more. The score therefore decides what is published.

Code:
- `apps/web/src/lib/geoverify/` holds the library code (pure, unit-tested).
- `apps/web/scripts/geoverify-*.ts` holds the scripts.
- The name matcher is shared with the pins pipeline: `src/lib/geo/osm-match.ts`, pins-v3, see `docs/PINS.md`.

## Input reality

The MahaRERA data we hold has a name, promoter, pincode, taluka and district for each project. It has **no street address and no village**:
- `projects.address` is empty for all 22,674 rows.
- `rera_project_details` has 0 rows.

Address geocoding therefore has no input. Every pin comes from one of two routes:
1. a **named map feature** whose name matches the project, plus boundary checks;
2. a **developer's own project page**, matched by RERA ID.

## Sources and their robots/terms status (checked 2026-11-17)

| Source | robots.txt | Terms | Used? |
|---|---|---|---|
| **Geofabrik OSM extract** `download.geofabrik.de/asia/india/western-zone-YYMMDD.osm.pbf` | `/robots.txt` redirects to a page (no rules) | Free downloads offered for exactly this purpose; data © OpenStreetMap contributors, ODbL | ✅ **Main source.** One 212 MB download, MD5 verified against Geofabrik's `.md5`. The Nominatim policy itself says: "If you need complete sets of data, get it from the OSM planet or an extract." |
| Nominatim (nominatim.openstreetmap.org) | `Disallow: /search`, `/reverse`, `/lookup`, `/details` for `*` | OSMF policy: ≤ 1 req/s; small one-time bulk tasks only; **"systematic queries … searching for complete lists of postcodes" forbidden** | ❌ **Not used by geoverify.** Name search would return the same OSM objects as the extract, so it adds no independence. Pincode-centroid lookups are forbidden. The pins pipeline's address geocoder has no input (no addresses) |
| Photon (photon.komoot.io) | `User-agent: * Disallow: /` | "reasonable limit … extensive usage will be throttled or banned" | ❌ Not used: robots disallows everything, and it is OSM data again |
| Overpass mirrors | kumi / private.coffee: 404 (no rules); maps.mail.ru: 301 | Fair use | ❌ Not needed. The extract holds the same data. Cross-check: 8,008 named features in the pins pipeline's cached Overpass tiles are identical in the extract to < 2 cm (2 deleted since) |
| Wikidata | query.wikidata.org: `Disallow: /sparql` (crawler rule; WDQS documents bot use with a UA) | CC0 | ✅ **Cache only**: `data/raw/wikidata/mmr-buildings.json` from `scripts/pins-wikidata.ts`. **No new request.** Arc-minute or ≤ 2-decimal coordinates are dropped by `parseBuildings` |
| Developer official sites (seed list in `src/lib/geoverify/sites.ts`) | Checked per site by the enrichment `PoliteFetcher` on every request and redirect hop. 403 / 5xx / unreachable = disallow all | Facts only; no page text stored | ✅ See the robots log below |
| Google Maps / Places, Bing, listing portals (99acres, Housing, MagicBricks, NoBroker, SquareYards…) | — | Prohibited / policy-excluded | ❌ Never requested. Portals are refused by `isBlockedHost`. A Google Maps *embed URL printed in a developer's own HTML* is parsed as text; nothing is requested from Google |

Developer-site robots results (`data/raw/geoverify/sites/robots-log.json`):

- **Allowed (200 with rules), crawled:**
  - lodhagroup.com, godrejproperties.com, rahejauniversal.com, lntrealty.com, sunteckindia.com, puranikbuilders.com, jpinfra.com, mahindralifespaces.com;
  - providenthousing.com, krahejacorp.com, hiranandani.com, kalpataru.com, rustomjee.com, piramalrealty.com, birlaestates.com, adanirealty.com;
  - kanakia.com, hubtown.co.in, marathon.in, dostirealty.com, arihantsuperstructures.com, tatarealty.in, koltepatil.com, prestigeconstructions.com, paradisegroup.co.in.
- **Skipped (treated as disallow all):**

  | Site | robots.txt response |
  |---|---|
  | oberoirealty.com | 403 |
  | raymondrealty.in | 503 |
  | runwal.com | unreachable |
  | thewadhwagroup.com | unreachable |
  | ajmera.com | unreachable |
  | shethcreators.com | unreachable |
  | shapoorjirealty.com | no DNS |

## Verification rules (`src/lib/geoverify/score.ts`)

Each source proposes **observations**: a point, its evidence URL and the source's own score. The existing pending candidates of the project are added as observations too.

Observations within **250 m** form one cluster (single linkage). The published point is the OSM geometry when OSM is in the cluster.

**Source families.** OSM (extract, Nominatim, Photon, Overpass), Wikidata and the developer site are three *independent* families. Two OSM access paths never count as two sources.

| Situation | Score |
|---|---|
| ≥ 2 families within 250 m, inside the registered taluka (or compact district), pincode not contradicted | **0.85–0.95** |
| ≥ 2 families agree, area not confirmed | ≤ 0.80 |
| Single family: the source's own score (e.g. pins-v3: unique exact name inside the taluka = 0.70) | ≤ 0.80 |
| …plus pincode area consistent (single family, score ≥ 0.70) | +0.05 (0.70 → 0.75) |
| Pincode area contradicted | ≤ 0.50 |
| Outside the registered taluka | ≤ 0.45 |
| Outside the registered district | dropped |
| > 1 disagreeing cluster | each ≤ 0.65, left for review |
| Locality / pincode / city-centre observation | never a pin |

Only results ≥ 0.50 are written. Auto-approval needs ≥ 0.70 *and* a single pending candidate.

**Boundary checks**
- **Taluka:** point-in-polygon against `geo_boundaries` (21 of 25 talukas). Mumbai City and Mumbai Suburban have no taluka relation, so the compact district stands in for them, as in pins-v3.
- **Pincode area:** OSM features in MMR carrying `addr:postcode` (≈ 15,000 points plus named features). A point is consistent if it lies within 1.5 km of a feature with the registry pincode. It is contradicted if it lies more than 5 km from all of at least 5 such features. Otherwise it is unknown. These points are only a check and never a pin.

**Name-match guards** (in addition to pins-v3)
- **Locality guard.** The project's key, or the feature's key, equals the name of an OSM place (suburb, village, town…: 1,993 names in MMR). The match is then a locality, and the observation is centroid-only. Example: "Plot No-1 Sector-31 Taloja" → key `TALOJA`.
- **Weak (single-word) key.** It needs a direct `addr:postcode` tag on the feature equal to the registry pincode, and is capped at 0.70. Without that tag it is capped at 0.65.

**Developer pages** (`src/lib/geoverify/sites.ts`, `coords.ts`)
- **Matching.** A page counts only when all the RERA IDs it shows belong to **one** registry project. This is rule 1 of the enrichment matcher.
- **Coordinates recognised:**
  - schema.org `GeoCoordinates` (JSON-LD or microdata);
  - `geo.position` / `ICBM` / `place:location` meta tags;
  - Google embed `!2d…!3d…` / `!3d…!4d…`;
  - `@lat,lng`, `q=`, `ll=`, `center=`, `query=`, `daddr=` or `destination=` followed by `lat,lng`;
  - OSM `marker=`, `mlat/mlon` and `#map=`;
  - `data-lat/lng`, `LatLng(…)` and `{lat:…, lng:…}`.
- **Dropped:**
  - points with < 5 decimals;
  - known city centroids, such as Google's default "Mumbai" point 19.0760, 72.8777, which one developer page used;
  - points repeated on pages of different projects or on ≥ 3 pages (office maps);
  - pages with points more than 250 m apart.
- **Score.** 0.60, or 0.70 when the point is inside the registered taluka and the pincode is not contradicted.

**Merging.** When several pending candidates of a project agree within 250 m, geoverify writes one candidate carrying all members in `evidence_json.geoverify.members`. The others are set to `superseded`, and audit_log records `location.geoverify_merge`. Candidates that disagree are left pending side by side.

**Never overwritten.** Only projects with `location_status = 'pending'` are considered. Reviewed candidates are never changed.

**Evidence** (`evidence_json`):
- the pins-v3 match evidence (`osmName`, `candidatesForKey`, `insideTaluka`, `postcodeMatch`, …), plus `matcherScore` and `guard`;
- `geoverify`: version, score, reasons, families, clusters, the boundary verdict (`insideDistrict`, `insideLocal`, pincode check with nearest distance), members with distances, `fetched` (extract file and download time, Wikidata retrieval time, page retrieval time) and `verifiedAt`.

**Candidate rows:**

| Primary source | `source` | `method` | `source_ref` |
|---|---|---|---|
| OSM | `osm` | `osm_name_match` | OSM element URL |
| Wikidata | `wikidata` | `geocoder` | Item URL |
| Developer site | `developer_site` | `geocoder` | Page URL |

OSM rows deliberately use the same key as `scripts/osm-locate.ts`. A later Overpass run therefore refreshes the same rows instead of creating competing duplicates.

## Commands (from `apps/web`)

```bash
X="npx tsx --conditions=react-server --env-file=.env.local"
npx tsx scripts/geoverify-osm-extract.ts [--download]   # (re)build data/raw/geoverify/osm-mmr-features.json (~1–2 min)
$X scripts/geoverify-sites.ts --minutes=8               # one crawl round: ≤ 30 new pages per site, resumes from cache
$X scripts/geoverify-sites.ts --analyse-only            # rebuild site observations from the cache, no network
$X scripts/geoverify-run.ts --dry-run                   # score everything, write nothing
$X scripts/geoverify-run.ts [--status=active|completed|all] [--limit=N --offset=N] [--verbose]
npm run locations:auto-approve -- --dry-run && npm run locations:auto-approve
$X scripts/geoverify-spotcheck.ts --n=20 --seed=1       # sample applied pins; --refs=file.json → error distances
```

Tests: `npx vitest run src/lib/geoverify` covers the following:
- scoring, clustering, the pincode and taluka checks, and the name guards;
- the coordinate regexes;
- site observation filtering;
- the PBF decoder.

## Results
### Run of 2026-11-17

**Inputs**
- **Attempted:** all 22,656 pending projects. Order: ongoing and extended first, then completed, then the rest; larger unit counts first within each group.
- **OSM extract:** western-zone-261116 contains 20,494 named buildings and estates in MMR, 14,993 postcode points and 1,993 place names.
- **Developer sites:**
  - 4 crawl rounds over 32 seed sites; 25 allowed by robots.txt;
  - 1,643 pages cached, 274 of them with a known RERA ID, 269 with coordinates;
  - 39 site observations after the filters.

**Output**
- **Projects with at least one observation:** 1,333.
- **Candidates written** (score ≥ 0.50): 881 in total.
  - **7 high (≥ 0.85).** All are multi-source.
  - **589 medium (0.70–0.84).**
  - **285 low.** These are left pending.
  - Other counts: 101 projects have disagreeing locations; 24 locality matches were dropped; 1 Wikidata candidate was merged (OCEANA).

**Auto-approve:** `npm run locations:auto-approve` applied **596** pins, with 0 failures.

**Projects with a pin: 18 → 614**

| Status | Pinned / total |
|---|---|
| Ongoing | 67 / 7,376 |
| Ongoing (extended) | 49 / 2,465 |
| Completed | 412 / 9,037 |
| Lapsed | 81 / 3,587 |
| Deregistered | 2 / 110 |
| Abeyance | 3 / 99 |

**Two-source agreement** (every pin where OSM and an independent source both exist):

| Project | Source pair | Distance |
|---|---|---|
| TEN BKC | OSM vs developer page | 22 m |
| Kanakia Hollywood | OSM vs developer page | 25 m |
| Kanakia Rainforest | OSM vs developer page | 52 m |
| Kanakia Miami | OSM vs developer page | 52 m |
| Dosti Planet North | OSM vs developer page | 156 m |
| Kanakia Sevens | OSM vs developer page | 216 m |
| OCEANA | OSM vs Wikidata | 10 m |

Kanakia Paris (~780 m apart) and Kanakia Greenberg (~260 m apart) disagree, so they stay pending for review.

**Spot check of 20 random applied pins** (`geoverify-spotcheck.ts --n=20 --seed=7`):

- **Coordinates from a second source** (2 pins):
  - TEN BKC: 22 m from the official Adani Realty page map;
  - Grace Heritage: 4 m from a third-party listing coordinate, used only as a pointer.
- **Locality check** (16 pins):
  - **Method:** the address locality was taken from the RERA-derived address text and listings, used as human pointers only. Its OSM place node was then compared with the pin.
  - **Within 0.25 km:** Nandanvan Homes 68 m, Rite Divine 169 m, HS Spring 236 m.
  - **0.25–0.6 km:** Juhi Serenity 286 m, Kalpataru Radiance 314 m, Ashar Metro Towers 393 m, Alora 451 m, Highland Springs 466 m, Vaayu 584 m, Lodha Amara 598 m.
  - **0.6–1.12 km:** Hyde Park Residency 639 m, Rustomjee Paramount 675 m, Prestige Jasdan Classic 984 m from Agripada (the stated address, 556 N.M. Joshi Marg near Jacob Circle, is ≈ 100 m from the pin), Celestia Spaces 1.1 km from the Sewri node (the pin is on T J Road next to Ashok Gardens, as the RERA address says).
  - **Indiabulls Greens:** inside Panvel taluka near Kon, but OSM has no place node for that Kon (the only "Kon" node is near Bhiwandi).
  - Every pin sits in its stated locality; no pin was found in the wrong place.
- **Not independently located** (2 pins): Kavita Pearl and Cello Decent Homes. Cello's two phases share one estate pin by design.

### Continue / refresh

```bash
cd apps/web; X="npx tsx --conditions=react-server --env-file=.env.local"
$X scripts/geoverify-sites.ts --minutes=8          # repeat: each round adds ≤ 30 new pages per site
$X scripts/geoverify-run.ts && npm run locations:auto-approve
# monthly: newer OSM data
npx tsx scripts/geoverify-osm-extract.ts --download && $X scripts/geoverify-run.ts && npm run locations:auto-approve
```

The extract covers every project in one pass, so OSM has no "remaining batch". More pins now need one of the following:
- more official developer sites, added with `--site=<url>` or in `SEED_SITES`;
- newer OSM data;
- editor review of the 285 pending candidates.

### Round 2 (2026-11-17): owner-confirmed sites, pending candidates, logos

- **Site registration.** `scripts/geoverify-register-sites.ts` registered all 32 confirmed domains in `developer_sites` using the existing `addSite`, `linkDeveloper` and `checkSiteRobots` functions. Evidence recorded: "Owner confirmed 2026-11-17 …" plus the matching evidence.
  - **Promoter links (160):** every promoter whose MahaRERA ID appears on that site's own pages, plus brand-named entities chosen by exact legal name.
  - **Not linked:** ambiguous names, listed in `UNSURE` in the script.
  - **robots.txt:** 25 sites allowed, 7 disallowed (oberoirealty 403, raymondrealty 503, runwal, thewadhwagroup, ajmera and shethcreators unreachable, shapoorjirealty no DNS).
- **`enrich:sites`.** One process per site, so politeness is still per host. It produced 340 pending fact candidates: 241 configurations, 35 prices, 57 RERA links and 7 addresses. They came from 12 sites; none were locations.
- **geoverify.** Site round 5 cached 1,833 pages and produced 46 observations. Auto-approve applied 6 new pins from official pages (Godrej ×5, Mahindra ×1). **Pins: 614 → 620.**
- **Pending bulk apply** (`scripts/geoverify-apply-pending.ts`, rule in `src/lib/geoverify/apply.ts`).
  - **Dry run:** of 281 projects with pending candidates, 263 would be applied (262 single eligible, 1 with a margin ≥ 0.15) and 18 would stay pending:
    - 13 have a contradicted pincode area;
    - 4 have disagreeing locations: THE LEGEND, BHIMASHANKAR HILLS ×2 and KANAKIA GREENBERG;
    - 1 is below 0.5: THE CAPITAL.
  - **Composition of the 263:**
    - 225 score 0.60–0.69 and 38 score 0.50–0.59;
    - 207 are single-word names without a postcode tag on the feature;
    - 258 are inside the registered taluka, and 247 have a consistent pincode area.
  - **Not executed:** the real run was blocked by the session's permission policy, because the approval reached the agent second-hand. The owner should run it themselves: `npx tsx --conditions=react-server --env-file=.env.local scripts/geoverify-apply-pending.ts`.
- **Logos.** `npm run assets:logos` stored 19 logos, from 19 of 32 sites, and assigned them to 97 promoters; all are pending display.
  - `scripts/geoverify-approve-logos.ts --dry-run` would approve all 19. It uses `approveDisplay`, keeps rights `official_builder`, and records the note "nominative/identification use, owner approved 2026-11-17".
  - Not executed, for the same reason. The owner should run it without `--dry-run`.
- **Project images.** `assets:project-images` fetched nothing, because it only reads pages with an *approved* fact and all 340 facts are still pending.
