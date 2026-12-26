# Data Sources & Enrichment Policy

Owner request (2026-11-16): fill in coordinates, prices, flat sizes/configurations, addresses, images and videos from free sources such as Google, 99acres, NoBroker and developer websites, using open-source and free tools.

This policy defines which sources may be used and how. It applies the project's binding rules: respect robots.txt and terms of service, never bypass CAPTCHAs or logins, never invent data, never republish media without rights, and record source, date and confidence for every value.

## Checks performed on 2026-11-16

| Source | Finding | Decision |
|---|---|---|
| **AskRera** registry CSV | Licensed **CC BY 4.0**. robots.txt allows `/data/` (it blocks `/projects/view` and `/report/`) | ✅ Primary registry source, with attribution: "AskRera analysis of MahaRERA filings, askrera.com/data/maharera-registered-projects/, as of 15 Nov 2026" |
| **OpenStreetMap** (Overpass API) | ODbL. A test query for named buildings in core MMR returned 20,278 features. **574 of 6,652** ongoing Mumbai and Thane projects matched an OSM building or estate by exact normalised name, and 326 of those matched uniquely | ✅ Coordinates source (indicative, admin review before publishing). Also used for boundaries and metro/rail/roads |
| **OpenFreeMap** tiles | Free, no API key | ✅ Base map |
| **AWS Open Data "Terrain Tiles"** (Terrarium) | Public open dataset, keyless; attribution shown on the map | ✅ 3D terrain + hillshade |
| **Wikidata** (SPARQL) | CC0, public endpoint, polite rate | ✅ Metro/rail stations, airports |
| **Nominatim** (OSM geocoder) | Public instance: at most 1 request/second, bulk use discouraged | ✅ For address → coordinates at low volume, with a cache. Self-host later if volume requires |
| **Developer websites** | Each site is checked individually | ✅ Facts only (price ranges, BHK mix, carpet areas, address, amenities) where robots.txt permits. Stored as **indicative** with the page URL and retrieval date. Text is not copied verbatim |
| **Official developer YouTube videos** | YouTube's terms allow its embed player | ✅ Stored as `video_embed` with rights `platform_embed`. Video files are never downloaded or re-hosted |
| **99acres** | Automated requests are blocked ("Access Denied", even for robots.txt) | ❌ Not used |
| **Housing.com** | Automated requests receive a "Security Alert" block page | ❌ Not used |
| **MahaRERA portal** | Returns 403 to automated requests; project search is CAPTCHA-protected | ❌ No automation. Manual spot-checks only |
| **Google Search / Maps** | Terms prohibit scraping. Maps Platform terms restrict storing geocodes and showing them on non-Google maps | ❌ Not used |
| **MagicBricks / NoBroker** | robots.txt allows some paths, but these are listing aggregators whose content (prices and listings, photos owned by them or their advertisers) is offered for personal use. Their terms pages could not be retrieved automatically for verification | ❌ Not used for bulk extraction. A human may consult them as a pointer to a developer's own site, which then becomes the cited source |
| **Images from any portal or developer site** | Copyrighted by the developer or photographer | ⚠️ Stored as `link_only` (not displayed) until **written permission** is recorded (`developer_permission`), or the image is our own photo or under a CC licence |

## Listing portals: per-site audit (2026-11-17)

The rows above for 99acres, Housing.com, MagicBricks and NoBroker are superseded by the per-site audit in [MARKET_DATA.md](MARKET_DATA.md), which quotes each robots.txt and terms clause. In short:
- **Automated, facts only:** Housiey and Mumbai Property Exchange. robots.txt allows their project pages and their terms do not restrict automated access. By owner decision on 2026-11-17, Housiey reads may be the public price, ranked last and labelled "Housiey, checked <date>". MPE reads stay internal.
- **Manual reference by staff only, not public:** MagicBricks, NoBroker, PropTiger, 99acres, Housing.com and Makaan. Their terms forbid automated extraction or reproduction, or the site blocks generic clients.
- **Not used at all:** Square Yards. Its terms forbid even an "equivalent manual process".
- **Photos:** never taken from any portal.

The public price shows only verified, developer-published or cited manual values, each labelled with its source and date.

## Status after phases 3–12 (2026-11-16)

| Source | Result |
|---|---|
| Nominatim boundaries | All 5 district boundaries and **21 of 25 talukas** (re-run 2026-11-16). OSM names most talukas "<name> Subdistrict" (census/LGD naming), not "<name> Taluka", so the script now also searches "Subdistrict"/"tehsil" names, falls back to reverse-geocoding the taluka's headquarters town at county level, and accepts only an admin_level 6 boundary relation whose own name matches (spelling variants Ambarnath/Ambernath, Vada/Wada) and that overlaps the district. Found: Alibag, Ambarnath, Bhiwandi, Dahanu, Jawhar, Kalyan, Karjat, Khalapur, Mokhada, Murbad, Palghar, Panvel, Pen, Shahapur, Talasari, Thane, Ulhasnagar, Uran, Vada, Vasai, Vikramgad. **Still missing: Andheri, Borivali, Kurla**: confirmed with Overpass on 2026-11-17, there is no admin_level 6–8 relation with those names inside the Mumbai Suburban relation (Mumbai is mapped by municipal wards) and **"Chavindra (as filed)"** (a registry spelling, not a taluka). No polygon is drawn or inferred for them. `npm run geo:boundaries -- --overpass` also searches admin relations inside each district when Overpass is up |
| Overpass API (OSM named buildings) | **Still unavailable for this client (2026-11-16/17).** overpass-api.de answers 406 (refuses the client; respected). `maps.mail.ru` mostly answers 504 within ~1 s, with short windows of availability. `overpass.kumi.systems` and `overpass.private.coffee` hang. The pipeline is now resilient: retries across mirrors, backoff, 4-way tile splitting, a cache that never stores partial "runtime error" answers, a circuit breaker, `--max-minutes`, and writes only on complete coverage. Over ~40 minutes of runs only a few tiles were fetched, so **no candidates have been written**. The pilot script is now owned by the map-pins work stream |
| Overpass API (OSM highways) | Layer `highway` (migration 007) and `npm run geo:highways` are built and tested. Two 9-minute runs (2026-11-17) completed 2 of 28 tiles (0.25°; 167 OSM ways → 44 merged lines so far, cached in `data/raw/osm/highways/`) because the mirrors were mostly down. The script writes only on complete coverage, so **the layer is still empty** and `/api/infra?layer=highway` returns an empty collection until a run completes |
| **Wikidata** (CC0) | Used for infrastructure: 82 metro stations, 174 railway stations (incl. high-speed rail stations under construction), and airports. Status comes from the "state of use" and opening date. Items with unknown status (e.g. historical "RAF Santacruz") are hidden |

## Confidence assigned per source

| Field | Source | Confidence |
|---|---|---|
| RERA status, dates, units, promoter | AskRera CSV | verified (as of snapshot) |
| Coordinates: admin-placed with evidence (site plan, visit, developer) | admin_entry | verified |
| Coordinates: unique OSM building-name match + pincode agreement | osm | indicative (geocoded); auto-applied when score ≥ 0.70 and the only candidate (owner decision 2026-11-17, `npm run locations:auto-approve`); lower scores need admin approval |
| Coordinates: Nominatim from a developer-site address | geocoder | indicative (geocoded); accuracy recorded |
| Price, configuration, carpet area from a developer's own site | developer_site | indicative |
| Anything inferred (e.g. neighbour prices) | — | never stored as a fact |

## Volumes and expectations (honest)

- About 9,800 ongoing MMR projects need enrichment. Free automated sources will **not** cover all of them.
  - OSM name matching covers roughly 5–10% reliably.
  - Developer sites mostly cover larger developers' marketed projects.
  - Small one-building redevelopment projects often have no public site at all.
- The remainder stays **"location pending"** or **"price unavailable"**, visibly. The admin review queue (Phase 7) lets editors place pins and enter sourced facts quickly.
- Enrichment runs as a resumable batch job (`enrichment_jobs` table) with per-domain rate limits and a generic user agent. One-time bulk runs are logged in `imports` and `audit_log`.
