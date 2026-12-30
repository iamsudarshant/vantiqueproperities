# Project pins (coordinates) from open sources

All 22,674 registered projects started with no coordinates (`location_status = 'pending'`). The pin pipelines below look for real coordinates in permitted open sources. Each result goes into the review queue `location_candidates` (migration 005). An editor approves candidates in **Admin → Location review**.

Nothing here writes `projects.lat`/`lng`, and these scripts never approve anything.

**The publish gate is 0.70.** On 2026-11-17 the owner decided that pins go live without manual review. The lead runs `npm run locations:auto-approve` (`scripts/auto-approve-locations.ts`). It applies every candidate with score ≥ 0.70 that is the only pending candidate of a project whose location is still pending. The score is therefore the effective publish decision, and the matcher keeps anything uncertain at or below 0.65. Bulk approval in the UI is separate: it still needs ≥ 0.85.

Policy: `docs/DATA_SOURCES_POLICY.md` and `prompt/rera_enrichment_multi_agent_prompt.md` (rules 1–9).

## Sources

| Source | Licence | Script | Candidate row | Notes |
|---|---|---|---|---|
| OpenStreetMap named buildings and residential estates, via Overpass mirrors `maps.mail.ru` and `overpass.kumi.systems` | ODbL | `scripts/osm-locate.ts` | `method='osm_name_match'`, source `osm`, `source_ref` = `https://www.openstreetmap.org/<type>/<id>` | overpass-api.de answers 406 to this client, so the script does not contact it. Tiles are cached in `data/raw/osm/tiles/` |
| Wikidata buildings (coordinates at whole arc-minutes or with ≤ 2 decimals, i.e. 1–2 km resolution, are discarded as not specific): direct instances of *building*, plus the subclass trees of *residential building*, *skyscraper*, *apartment building* and *tower block*, with P625 coordinates inside lat 18.5–20.25, lng 72.6–73.6 | CC0 | `scripts/pins-wikidata.ts` | `method='geocoder'` (the enum has no Wikidata value), source `wikidata`, `source_ref` = `https://www.wikidata.org/wiki/Q…` | One SPARQL query per run, cached in `data/raw/wikidata/mmr-buildings.json`. Hotels and religious, school and museum buildings are excluded |
| Nominatim (OSM geocoder) | ODbL | `scripts/pins-geocode-addresses.ts` (reuses `src/lib/enrich/geocode.ts`) | `method='geocoder'`, source `nominatim` | Queries only projects that have an address (`projects.address` or `rera_project_details.address_line`). Never used as a name search. 1 request/s, `countrycodes=in`, cached in `data/raw/nominatim-geocode/`, at most 300 requests per run by default. Scores are capped at 0.80, so these are never bulk-approvable |
| Official developer websites (approved in `/admin/enrichment`) | facts only | the existing enrich module (`npm run enrich:sites`) | schema.org `geo` facts become a `geocoder` candidate (score 0.60) when an editor approves the fact | Not re-implemented here |

Not used: Google Maps/Search, Bing, listing portals (99acres, Housing, MagicBricks, NoBroker, SquareYards), MahaRERA private APIs. Candidates never use pincode or locality centroids: each points at one named building or estate, or at a street-level-or-finer address result. Projects with no such location get an area pin (owner decision 2026-12-30, see "Area pins").

## Matching and scoring (`src/lib/geo/osm-match.ts`, shared by OSM and Wikidata)

**Names.** `nameKey()` uppercases the name, removes parenthetical remarks, turns `&` into AND, and drops these parts:

- legal and society noise: CHS, Co-op Housing Society Ltd, Pvt, Ltd, SRA…;
- sub-building qualifiers with their identifiers: *Tower A*, *Phase 2*, *Wing A and B*, *Part-1*, *Sector-VIII*, *Bldg No. 3*, *A1*;
- stray single letters and numbers.

For example, "Lodha Sterling - Tower C" and "Lodha Sterling Tower A" share the key `LODHA STERLING`. `fullKey()` keeps the qualifier and is used to prefer the exact tower.

**Dropped outright:**

- generic names, where every word is on a stop list (Sai Darshan, Om Sai Residency, Imperial…), and keys under 6 letters;
- keys that resolve to more than 3 distinct sites;
- points outside the project's district boundary;
- OSM features that are not project buildings: places of worship, schools, hospitals, hotels, stations, historic sites.

**Sites.** Features with the same key within 500 m of each other are treated as one site (the towers of one complex). The pin is placed on one real feature in that site, chosen in this order:

1. the feature whose full name matches the project's full name (the exact tower);
2. the `landuse=residential` estate;
3. the feature nearest the middle of the cluster.

| Component | Effect |
|---|---|
| Exact normalised base-name match on a building or residential estate | base 0.50 |
| Key resolves to exactly one site | +0.10 |
| Full name incl. tower/wing matches a feature exactly (only when the name has a qualifier) | +0.05 |
| Feature `addr:postcode` / Wikidata P281 equals / differs from the registry pincode | +0.25 / −0.30 |
| Only when the feature has no postcode: ≥ 2 named OSM features within 750 m carry `addr:postcode`, and most equal / none equal the registry pincode | +0.15 / −0.20 |
| Inside / outside the local area: the project's taluka boundary (21 of 25 talukas have one), or, when the taluka has none, its district if that district is compact (< 600 km²: Mumbai City, Mumbai Suburban) | +0.10 / −0.25 |
| OSM `operator`/`owner`/`brand`/`developer`/`builder`, or Wikidata P178/P127, shares a distinctive token with the registered promoter / has tags but shares none | +0.15 / −0.05 |
| …or, instead, the tag names the brand that is also in the project name (promoter is an SPV, e.g. "PRL Developers" for "Piramal Revanta" with tag "Piramal Realty") | +0.10 |
| Weak key (one distinctive word, short) | −0.10 |
| The same key is registered under ≥ 2 pincodes and no postcode evidence picks this project | −0.15 |

**Caps at 0.65, below the publish gate:**

- no corroboration at all (no local area, postcode, developer or brand evidence): a name-only match;
- more than one site for the key (ambiguous cluster);
- a weak key without postcode evidence;
- a key registered under ≥ 2 pincodes without postcode or developer evidence.

Scores are clamped to the range 0–1. Bands: high ≥ 0.85, medium 0.70–0.84, low < 0.70.

Typical outcomes:

| Match | Score |
|---|---|
| Unique name inside the right taluka or compact district | 0.70 (publishes) |
| Plus a developer tag | 0.85 |
| Unique name with a matching `addr:postcode` | ≥ 0.85 |
| Name-only, district only (e.g. Thane district without a taluka polygon) | 0.60 (stays in review) |
| Two or more sites | ≤ 0.65 |

Evidence stored in `evidence_json`:

- `osmName`, `nameKey`, `candidatesForKey` (number of sites), `featuresInSite`, `exactBuildingName`;
- `postcodeMatch`, `nearbyPostcode`, `insideDistrict`, `insideTaluka`;
- `localAreaKind` (`taluka` or `compact_district`), `developerMatch`, `brandMatch`, `developerTags`, `weakName`, `registryPincodesForKey`;
- `matcher` (`pins-v3`).

**Re-runs.** These are idempotent, keyed by `(project_id, source_ref)`. Only pending candidates are refreshed. Reviewed ones (approved, rejected, superseded) are never changed. A complete OSM run deletes this source's stale pending candidates. The Wikidata run does the same. The Wikidata run also skips a pin that lies within 100 m of another source's pending pin for the same project, because a duplicate would block approval. A matcher run may emit two candidates for one project (two sites). That is intended: competing candidates are never auto-approved.

## Recovering locations from the MahaRERA export (`locations:recover`)

Run after `import:maharera-export`. Needs `data/raw/geoverify/osm-mmr-reference.json` (`npx tsx scripts/geo-reference-extract.ts`, reads the local OSM extract). No network.

| Method | What it uses | Measured on projects with a good geotag | Stored accuracy |
|---|---|---|---|
| reading | geotag typed as degrees-minutes-seconds ("19.051026" = 19°05'10.26") or swapped, near its PIN code | not measured (few cases) | 150 m |
| filed | filed geotag that the import skipped, near its PIN code or at the named village | not measured | 150-1000 m |
| sibling | same project or same plot, already located | half within 13-31 m, 92-96% within 500 m | 150-300 m |
| nearby | same promoter, village and PIN code | half within 88 m, 81% within 500 m | 500 m |
| street | street named in the address (OSM) | half within about 220 m, 75-79% within 500 m | 500-1000 m |

Anything over 250 m shows as "Location approximate". The run also moves or clears pins that cannot be right (in the sea, rounded, or far from the PIN code and the named village); verified pins are never touched. ### Area pins (`-- --area`)

Owner decision 2026-12-30: projects whose site is not known are placed at the middle of their PIN code, or of their locality where the PIN code is wide.

- The stored accuracy (1.5-8 km) is the distance that covers 80% of the known projects in that PIN code. It always shows as "Location approximate (± …)".
- An area pin still counts as needing a pin (`src/lib/area-pin.ts`): it is in Admin → Location review → "Unpinned projects" as approximate, and any better location replaces it, including from the import and `locations:auto-approve`.
- Area pins are not used for nearby distances, structured data (JSON-LD), PIN-code distance checks, street photos or the offline map.
- To remove them all: clear projects whose current location provenance has a `source_ref` starting `recover:area:`.

## How to re-run

From `apps/web`, with `X = npx tsx --conditions=react-server --env-file=.env.local`:

```bash
$X scripts/osm-locate.ts --max-minutes=7      # repeat until the summary says coverage: complete (exit 2 = incomplete, nothing written)
$X scripts/osm-locate.ts --dry-run            # match from the cache and report, write nothing
$X scripts/pins-wikidata.ts [--refetch]       # one SPARQL query (cached)
$X scripts/pins-geocode-addresses.ts          # only projects with an address; --limit=N caps requests (default 300)
$X scripts/pins-report.ts --spot=10 --seed=1  # coverage + random spot-check of bulk-approvable candidates
```

OSM notes (see also `docs/RUNBOOK.md`, "Overpass pipelines"):

- The 45 tiles of 0.2° split adaptively to 0.025° when a mirror fails.
- Every sub-tile is cached, so `--step=0.1` reuses earlier work.
- After 3 dead tiles in a row the run stops ("mirrors appear down").
- Candidates are written only when every tile is available. A partial index would make names look unique.

## Current coverage (2026-11-17, `vpapp_mmr`)

| Source | Candidates | Status | Scores |
|---|---|---|---|
| Wikidata | 20 projects matched, out of 123 usable buildings (124 returned; 1 dropped for arc-minute coordinates) | 18 auto-applied by the lead before the 0.70 gate was recalibrated; 2 pending | Pending ones: 0.60 (OCEANA) and 0.35 (THE CAPITAL), so they stay out |
| OSM | 0 written | Fetch incomplete: 11 of 45 top-level tiles cached (31 cache files) | `maps.mail.ru` answered 504 to most requests and `overpass.kumi.systems` hung (100 s timeouts), about 1–2 successful requests per 7-minute chunk over ~85 minutes. Candidates are not written while coverage is partial |
| Nominatim | 0 | 0 projects have an address (`projects.address` = 0, `rera_project_details` has 0 rows) | — |
| Developer sites | 0 | `developer_sites` and `fact_candidates` are empty | — |

- **Ongoing/extended covered:** 6 of 9,841. Of the 20 Wikidata-matched projects, 5 are ongoing, 1 ongoing_extended, 7 completed and 7 lapsed. Only 2 of these 6 still have a pending candidate. The other 4 were auto-applied.
- **Ready for auto-approval (≥ 0.70, unique) now:** 0. **Ready for bulk approval (≥ 0.85, unique) now:** 0.

**Spot-check of the ≥ 0.70 band.** All 18 Wikidata pins (7 distinct sites) were checked against the registered pincode and ward/taluka:

| Site | Projects | Finding |
|---|---|---|
| Marathon Futurex, Lower Parel 400013 | 3 | Correct |
| Piramal Aranya, Byculla 400010 | 4 | Correct |
| Kohinoor Square, Dadar W 400028 | 2 | Correct |
| Palais Royale, Worli | 1 | Correct building. Registry pincode 400013 is the adjacent area |
| Piramal Revanta, Mulund W 400080 | 6 | Correct locality |
| Three Sixty West, Worli 400025 | 1 | Plausible locality, building position not independently verified |
| Omkar 1973, Worli | 1 | **Wrong:** Wikidata gives an arc-minute coordinate (19°01′ N, 72°49′ E), not the building. Now excluded by `isCoarseCoordinate`. Approved pin #11861 should be cleared |

Precision for the band: 16 of 18 confirmed, 1 plausible, 1 wrong. By site: 5 of 7 confirmed, 1 plausible, 1 wrong.

Under the current matcher (pins-v3) all of these except Omkar 1973 still score ≥ 0.70.

**To continue OSM** when the mirrors recover, repeat `scripts/osm-locate.ts --max-minutes=7`. Every chunk resumes from the tile cache. The dense core (lat 18.85–19.35, lng 72.75–73.15) is fetched as 0.1° quadrants straight away.
