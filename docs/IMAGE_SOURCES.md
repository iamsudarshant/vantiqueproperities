# Project images from trusted sources

The owner asked on 2026-11-24 to "find the ways to update actual project images from internet and all the trusted sources". This page covers four things:

- the legitimate sources, ranked;
- how the importer works;
- what a 20-project dry-run pilot against the live database found;
- the exact commands to run.

The work extends [ASSETS.md](ASSETS.md), which covers the existing `assets:project-images` pipeline, and it follows [DATA_SOURCES_POLICY.md](DATA_SOURCES_POLICY.md).

**Rules that bind every source:**
- We never request listing portals (99acres, Housing.com, MagicBricks, NoBroker, SquareYards, CommonFloor, Makaan, PropTiger and others) or Google.
- No CAPTCHA or bot-block bypass, no IP masking and no logins.
- robots.txt is checked for every host, and for every image URL, before the request.
- Requests are at least 5 s apart per host. We send the generic User-Agent `MMR-Property-Map/0.1 (open-data research)`.
- Every stored image records its source URL, source page, licence or rights, and attribution.
- Nothing is invented. A missing image stays missing.

## Sources, ranked

| Rank | Source | How it is tied to a project | Licence / rights | Coverage (live DB, 2026-11-24) | Cost | Risks | Status |
|---|---|---|---|---|---|---|---|
| 1 | **Developer official website**: og:image, gallery `<img>`, JSON-LD images, the original behind Next.js `/_next/image` | Pages the enrich crawler matched to the project, where an editor **approved** a fact (`fact_candidates.status='approved'`) on an **approved** `developer_sites` row | `official_builder`. The owner states written permission is held from the developer (2026-11-17), so images are published with that note, as the existing 240 were | 64 projects have a matched page. 1,139 published projects (548 active) belong to promoters with an approved site, so more `enrich:sites` matching is the biggest lever | Free | Many image CDNs disallow robots (see pilot). Keyword filters miss some people or stock photos. Images rendered only by JavaScript are not seen | **Automated** |
| 2 | **Manual upload by an admin or agent** (Admin → Projects → media) | Chosen by a person | Whatever is recorded: `developer_permission`, `owned`, `licensed` | Unlimited | Staff time | Wrong project or rights if careless | Exists already |
| 3 | **MahaRERA project photos and plans** | The registration itself | `official_regulatory` | 1,002 layout or sanctioned-plan documents are indexed, but none are stored | Staff time | The portal answers 403 to automation and its search is CAPTCHA-protected | **Manual only.** An agent downloads the file in a browser and uploads it in Admin → Projects with rights `official_regulatory` |
| 4 | **Wikimedia Commons**, through Wikidata P18 or OSM `image` / `wikimedia_commons` / `wikidata` tags | The Wikidata item or OSM element behind the project's **approved** pin (`location_candidates`) | CC0, PD, CC BY or CC BY-SA only. NC, ND, GFDL-only and unknown licences are refused. Indian law allows photographs of buildings (Copyright Act s.52(1)(s)) | 19 projects have a Wikidata-linked pin. Of 849 approved OSM pins, the local extract shows image tags on **1** | Free | A famous-building photo may show an older phase. Attribution must be shown, and CC BY-SA needs the licence named | **Automated, queued for review** |
| 5 | **Official developer YouTube thumbnails** (`i.ytimg.com`) | A video embedded on the approved developer page, or an OSM `image` tag pointing at one | Developer's video, `official_builder`. YouTube's terms cover the embed player; a thumbnail is a still of the developer's own video | Pilot: 1 of 20 projects. No `video_embed` rows are stored yet | Free | A thumbnail may be a title card with text or people, or a third-party channel | **Automated, queued for review** |
| 6 | **Brochure PDFs already stored** (`media_assets.kind='brochure_pdf'`) | The brochure is attached to the project | Developer's brochure, `official_builder` | **0** brochures are stored today (none uploaded, and MahaRERA documents are indexed but not downloaded) | Free (unpdf + sharp, already installed) | Brochure pictures are often artist's impressions or carry text. They are embedded images only: we never rasterise a whole page | **Automated, queued for review.** Ready for when brochures are uploaded |
| 7 | **Mapillary** street-level imagery | Images within about 60 m of a **verified** pin | CC BY-SA 4.0 | 3 published projects have a verified pin | Free API, needs `MAPILLARY_TOKEN` | `graph.mapillary.com/robots.txt` disallows `/` for all agents. Images are served from `fbcdn.net` (blocked host). A street photo may not show the building | **Built but always skipped**: robots.txt is checked first on every run |
| 8 | **Openverse** (CC search) | Name search only, which is weak | CC licences | n/a | Free | Name matches are unreliable for buildings (confidence 0.2) | **Built but always skipped**: `api.openverse.org/robots.txt` disallows `/v1/images/` for all agents (checked 2026-11-24) |
| — | Listing portals, Google Images or Maps, social networks | — | — | — | — | Terms and policy | **Never** (blocked in code: `isPortalHost`) |

### Wikimedia specifics

robots.txt of `commons.wikimedia.org` and `www.wikidata.org` disallows `/w/` (api.php), `/api/` and `/wiki/Special:` for every agent. `query.wikidata.org` disallows `/sparql`. The importer therefore reads only ordinary article pages:

1. the Wikidata item page (`/wiki/Q…`, its P18 statement);
2. the Commons category page (`/wiki/Category:…`);
3. the Commons file page (`/wiki/File:…`): its machine-readable `licensetpl_*` block and author row. A file with several licences is used under the first acceptable one.

Image bytes come from `upload.wikimedia.org`, which robots.txt allows. We take the 1280 px rendition when the original is wider.

**Wikimedia's User-Agent policy** requires contact details. `upload.wikimedia.org` answered **429** to the generic User-Agent during testing. The importer therefore downloads Commons files only when `MEDIA_SOURCES_CONTACT_URL` is set to the operator's **public website** (for example `https://www.<your-domain>`, never a personal e-mail). The User-Agent then becomes `MMR-Property-Map/0.1 (open-data research; +<url>)`, keeping the same robots.txt product token. Without the variable, Commons candidates are recorded as `skipped` with that reason and are retried on the next run.

## How the importer works

- **Code:**
  - `apps/web/scripts/images/import.ts`: the command-line tool.
  - `apps/web/src/lib/media-sources/*`: discovery, the network client, licences, PDF handling, storage and review.
  - `apps/web/src/app/admin/media-sources`: the review page.
- **Migration:** `db/migrations/037_media_sources.sql`, rollback `db/rollback/037_media_sources_down.sql`.

### Dry run (default)

The dry run fetches pages politely and checks robots.txt for every candidate image host. It **downloads no image bytes and writes nothing to the database**. It reports, for each source, how many projects it could apply to and how many have new candidates. `--json` saves the full report.

### `--apply`

For each new candidate the importer:

1. downloads the image and sniffs its type (PNG, JPEG or WebP; SVG and GIF are skipped);
2. skips it if it is under 300 px;
3. de-duplicates it: by SHA-256 globally, and by perceptual hash (dHash, ≤ 6 bits) against every image already linked to the project, MahaRERA plans included;
4. stores the file under `assets/project-images/<sha>`, records a `media_assets` row linked in `project_media`, and records a `media_source_candidates` row.

The row recorded in step 4 depends on the source:

| Source | Rights stored | Review status | Public? |
|---|---|---|---|
| Developer website, image served from the approved site's host or a subdomain of it | `official_builder` | `approved`, `review_note` = owner attestation | **Yes**, at once. A primary elevation is set if the project has none |
| Developer website, image served from any other host (CDN, stock, partner banner) | `official_builder` (proposed) | `pending`, confidence 0.6, image host named in the source | No, until approved (review fix 2026-11-24) |
| YouTube thumbnail of a video embedded on the approved page, brochure image | `official_builder` | `pending` | No, until approved (here or in Admin → Assets) |
| YouTube video known only from an OSM `image` tag | — | refused ("channel owner not established") | Never (review fix 2026-11-24) |
| Wikimedia Commons, Mapillary, Openverse | `link_only`, with `licence`, `attribution` ("Author · CC BY-SA 4.0 · via Wikimedia Commons"), `rights_holder` = author and `permission_evidence_url` = licence URL | `pending` | No. **Approve** switches rights to `cc_licence` or `public_domain` |

Rows are never deleted:
- Rejected and duplicate rows are never queued again.
- Skipped and failed rows are retried, because robots.txt, the contact URL or the network may have changed.
- An editor's decision is never overwritten by a later run.

### Admin → Media sources (`/admin/media-sources`, editor)

The page lists candidates, filtered by status and source. Each one shows:
- a preview;
- the project;
- the **match basis and evidence link** (approved page, OSM element or Wikidata item);
- the credit line;
- the licence link;
- the source page.

Actions:
- **Approve for display:** needs a note (pre-filled with the licence check or the owner attestation) and a ticked confirmation.
- **Reject:** the image is hidden. An approved open-licence image goes back to `link_only`.
- **Set as cover:** the image becomes the project's primary elevation, one per project, the same rule as Admin → Assets.
- **Back to pending.**

The page also lists recent `--apply` runs. Every action writes `audit_log` (`media_source.approve`, `.reject`, `.set_cover`, `.reset`, and `media_sources.run`). Before migration 037 is applied, the page shows the setup steps instead.

## Pilot: dry run, 20 real projects, live DB `vpapp_mmr`, 2026-11-24

**Run:** read-only, 43 HTTP requests, about 4 minutes. The report is in `data/raw/media-sources/pilot-2026-11-24.json`, which is git-ignored.

**Sample:** chosen for coverage, not at random:
- 12 projects with an approved developer page, across 9 developers;
- 7 projects with a Wikidata-linked pin;
- the one OSM element with an image tag.

The sample is biased towards projects that have *some* signal. The source table above has population numbers.

**Per-source hit rates.** "Applicable" means the project has the signal the source needs. "New" excludes images already stored.

| Source | Applicable | With candidates | **With new, allowed candidates** | New candidates | Refused before download |
|---|---|---|---|---|---|
| developer_site | 12 / 20 | 12 | **6** (50% of applicable) | 26 of 89 found | 58: 53 robots.txt of the image CDN, 5 portal or social hosts |
| wikimedia_commons | 7 / 20 | 3 | **3** (43%) | 3 (CC BY-SA 3.0 ×2, CC BY 4.0) | 1: GFDL-only |
| developer_youtube | 14 / 20 | 1 | **1** | 1 | 0 |
| brochure_pdf | 0 / 20 | 0 | 0 | 0 | none stored |
| openverse | 20 / 20 | 0 | 0 | 0 | 20: robots.txt |
| mapillary | 0 / 20 | 0 | 0 | 0 | token not set; robots.txt would refuse |

**What it means:**
- **10 of 20** projects get at least one new candidate.
- **6** of them have no public image today:
  - Raheja Solaris-1 (8 new)
  - Hiranandani Highland (5)
  - Palais Royale
  - Kohinoor Square Phase 1
  - Oceana
  - Runwal Eirene

  The other four (Godrej Nirvaan, La Vita, One Dosti, Birla Taranya) gain more photos.
- **robots.txt is the main limit on developer sites.** The image hosts of Kanakia (`www.kanakia.com` asset paths), Kalpataru (`d2j4tkbto6uvqv.cloudfront.net`, which answers 403 to robots.txt and is treated as "disallow all"), Lodha (`/sites/default/files/`), Tata (`media.tatarealty.in`) and Dosti (`assets.dostirealty.com`) disallow automated fetching, so their images are refused and nothing is downloaded.
  - **Next step:** ask those developers for a press kit or media folder, and upload it manually.
  - Unwrapping `/_next/image?url=` to the original upload (Raheja) is what made Raheja's 8 images reachable. The original host's own robots.txt allows `/uploads/`.
- **Wikimedia covers famous towers only.**
  - 3 of 7 Wikidata-linked projects have a usable P18 photo.
  - A 4th (The Capital) is GFDL-only and was refused.
  - Of the 849 OSM-matched pins, only 1 element carries an image tag. That one is a YouTube thumbnail, not Commons.
- **Brochure and Mapillary contribute nothing today.** No brochures are stored, and Mapillary's API is robots-disallowed. Openverse is robots-disallowed.

**Expected at full scale:**
- Developer sites: 64 matched projects × about 50% gives about 30 projects.
- Commons: about 8 of the 19 Wikidata-linked projects.
- That is roughly **40 projects**, against 35 with a public image today.

To grow beyond that:
1. Match more project pages on the 32 approved developer sites (`npm run enrich:sites`): 1,139 published projects belong to those promoters.
2. Upload brochures and press kits obtained from developers.
3. Have agents capture MahaRERA plans manually.

## Commands

From `apps/web`. The repository has no npm script for this yet; see "Package script" below.

```
# 1. Dry run (no writes, no image downloads), default 20 projects with a signal, all sources
npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts

# Pilot exactly as run above, saving the report
npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts --project 3467,4777,5346,9152,10092,12311,6908,2702,22637,5587,20014,22619,12006,7206,10284,11920,12246,12458,12767,531 --json ../../data/raw/media-sources/pilot-2026-11-24.json

# 2. Before the first apply: back up, then migrate (applies 037)
npm run db:backup
npm run db:migrate

# 3. (Optional, for Commons downloads) the public website as Wikimedia contact, in .env.local
#    MEDIA_SOURCES_CONTACT_URL=https://www.<your-public-domain>
# (Optional) MAPILLARY_TOKEN=…   currently has no effect: Mapillary's robots.txt disallows its API

# 4. Apply (writes): the 10 pilot projects that had new candidates, or a source and limit
npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts --apply --project 3467,9152,2702,5587,20014,22619,12006,11920,12767,531
npx tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts --apply --source developer_site --limit 64

# 5. Review the queue: /admin/media-sources (editor)

# Tests (offline)
npx vitest run src/lib/media-sources
```

**Options:**
- `--apply`: write; without it the run is a dry run.
- `--project 1,2,3`: specific projects.
- `--limit N`: projects selected automatically when `--project` is not given (default 20). Those with the fewest public images come first.
- `--source a,b`: any of `developer_site`, `developer_youtube`, `brochure_pdf`, `wikimedia_commons`, `openverse`, `mapillary`.
- `--max-per-project N`: default 8.
- `--json path`: save the report.

**Package script** (to be added by integration): `"images:import": "tsx --conditions=react-server --env-file=.env.local scripts/images/import.ts"`

**Files written outside the database:**
- `data/raw/media-sources/osm-image-tags.json`: a cache of OSM tags read from the local Geofabrik extract, so no Overpass call is made. It is rebuilt when the extract changes.
- The optional `--json` report.

## Rollback

```
npm run db:backup
mysql -uroot vpapp_mmr < ../../db/rollback/037_media_sources_down.sql
```

This drops the queue and run tables and the source-registry rows that 037 added. Stored files and `media_assets` rows are **kept**:
- `link_only` ones are never public;
- developer-website ones carry the owner attestation and can be rejected in Admin → Assets.

## Apply runs: 2026-11-25

Backup first: `backups/vpapp_mmr-20261125-055324.sql.gz`.

| Run | Scope | Result |
|---|---|---|
| #1 | 10 pilot projects | 13 stored. 3 were junk and were rejected afterwards: 2 Godrej footer badges (App Store, Google Pay) and Dosti `Union-bg.png`. |
| #2 | `--limit 64`, all sources | Nothing found. Openverse and Mapillary had selected every verified project, so the auto-selection was fixed (below). |
| #3 | `--limit 1000`, `developer_site,developer_youtube,wikimedia_commons,brochure_pdf` (921 projects with a signal) | 25 published, 15 queued, 25 duplicates, 389 skipped (filters, robots.txt), 3 failed. 1 lifestyle stock image (Rustomjee Cleon) was rejected after a visual check. |

**Net result:** 32 images are live across 10 projects: Raheja Solaris 1, 2 and 3, Godrej Nirvaan, L&T Seawoods, Rejuve 360, Rustomjee Seasons, Parishram, Aden and Cleon, and The Gateway. 17 more wait in `/admin/media-sources`.

Filter changes made the same day:
- `skipAfterDownload` rejects images whose shorter side is under 200 px (badges and strips).
- The ICON keywords gained footer, navbar, app/play store, Google Pay, UPI and payment, bg and background, pattern, texture, overlay, shape, vector, ornament and separator.
- `selectProjects` no longer lets Openverse select projects. Mapillary selects projects only when `MAPILLARY_TOKEN` is set.

Wikimedia Commons: 4 photos were found but not downloaded (Palais Royale, Kohinoor Square, Oceana and 1 more). They will download on the next run once `MEDIA_SOURCES_CONTACT_URL` is set.

**Owner review (2026-11-25, later):**
- Approved the 10 Godrej renders: Nirvaan, Exquisite, Bayview, Nest and RKS.
- Made the wide render the cover for Bayview, Nest and RKS, which had no cover.
- Rejected 5 advertisement video thumbnails: Kanakia Wallstreet, Kanakia Paris ×3 and Rustomjee Ashiana.
- Then approved the two YouTube stills: The Gateway (aerial) and Kalpataru Summit (interior, now its cover).
- Now: **44 images live across 16 projects**. Nothing pending.
