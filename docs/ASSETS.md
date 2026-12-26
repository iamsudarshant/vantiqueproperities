# Assets: logos and project images (Agent G)

How builder logos and project images are collected, stored and approved for display. This follows `docs/DATA_SOURCES_POLICY.md`, and Agent G in `prompt/rera_enrichment_multi_agent_prompt.md`.

## Source priority

| # | Source | What we do | `rights` |
|---|---|---|---|
| 1 | MahaRERA uploaded plans and layouts | Registered by the RERA document agent (B) | `official_regulatory` |
| 2 | The builder's own official website or brochure | Automated, only for sites with status `approved` in Admin → Enrichment (`developer_sites`), with robots.txt honoured | `official_builder` |
| 3 | The builder's official social or Google Business profile | **Not automated**: these need logins and the platform terms forbid it. Every run records it as `not_found` (`source_registry.builder_social_profile`, `manual_only`) | — |
| 4 | Listing portals (99acres, Housing, MagicBricks, NoBroker, …) | **Never fetched.** Their hosts and social/CDN hosts are blocked in code and recorded as `policy_excluded` | (`third_party_reference_only` if a licensed feed ever adds one) |

**Nothing is public by default.** `media_assets.is_public` is a generated column. An `official_builder` or `official_regulatory` asset becomes public only when an editor sets `display_approved = 1` in Admin → Assets. That approval needs a note on the permission or terms that allow republishing, plus a ticked confirmation.

Watermarks are never removed. Images are stored byte-for-byte as downloaded. The only exception is SVG and GIF, which are rasterised to PNG; see below.

## Politeness

Every request goes through `src/lib/enrich/fetcher.ts`, which is imported unchanged, wrapped by `src/lib/assets/download.ts`. The same rules apply to HTML pages and image URLs:

- A generic User-Agent (`MMR-Property-Map/0.1`). No cookies, no logins, no forms, no CAPTCHA handling.
- robots.txt of **each image's host** is fetched once and checked before the request and on every redirect hop. An unreachable robots.txt, or one answering 401, 403, 429 or 5xx, means "disallow".
- One shared per-host throttle covers robots.txt, HTML and image requests: at least 5 s apart, or longer if the site sets a `Crawl-delay`. A site asking for more than 60 s is skipped.
- Limits: a 15 s timeout, at most 3 redirects, 10 MB per image, 2 MB per HTML page.
- Images per run:
  - logos: at most 4 per site;
  - project images: at most 12 per page and 30 per project.

## Logos (`npm run assets:logos`)

Logos are collected per promoter or group, never per project. For each approved site:

1. Fetch the home page (`developer_sites.url`).
2. Collect candidates and score them (`src/lib/assets/logo.ts`). In descending order:
   1. A header `<img>` whose alt, class, id or src mentions "logo".
   2. JSON-LD `Organization.logo`.
   3. Any other "logo" `<img>`.
   4. `apple-touch-icon`.
   5. `<link rel="icon">`.
   6. `og:image`. This is usually a share banner, so it only competes when its URL says "logo". Large JPEG banners are refused.

   Excluded: partner, bank, award, certification, social-network, MahaRERA and footer logos, and `.ico` files (they cannot be decoded).
3. Download the best few candidates. Then sniff the type, read the dimensions and rank them:
   - SVG first;
   - then PNG of at least 200 px, transparent first;
   - then anything else.

   Images under 64 px are refused.
4. Compute the perceptual hash, store the file, and insert `media_assets`:
   - `kind = 'logo'`, `asset_type = 'logo'`;
   - `rights = 'official_builder'`, `display_approved = 0`;
   - `developer_id`, `source_name`, `source_url`, `source_page_url`, `fetched_at`.
5. Set `developers.logo_asset_id` for every promoter linked to the site (`developer_site_entities`). The old value is written to `record_history`.

   A logo is **never replaced** if an editor approved or chose it. An image an editor rejected is never re-assigned.

If nothing official is found, `logo_asset_id` stays `NULL`. A similarly named company's logo is never used: only sites approved by an admin, with evidence, are read.

## Project images (`npm run assets:project-images`)

Source pages are the official pages the enrich crawler matched to a project, where an editor **approved** at least one fact from that page (`fact_candidates.status = 'approved'`) and the site is still approved. Each page is fetched again politely.

- **Discovery** (`src/lib/assets/images.ts`):
  - `<img>`, including lazy `data-src` attributes and the widest `srcset` entry;
  - `<picture><source srcset>`;
  - JSON-LD `image` / `photo` / `ImageObject`. Organization logos are ignored.
- **Skipped and recorded** in `asset_fetch_log`:
  - **People:** keywords such as team, people, family, couple, model, man, woman, portrait, testimonial, director.
  - **Stock photos:** shutterstock, istock, getty, adobe stock, depositphotos, dreamstime, 123rf, freepik, pexels, unsplash, pixabay.
  - **Icons and UI graphics:** logo, icon, sprite, whatsapp, arrow, banks, awards.
  - **Graphics formats:** SVG, GIF and ICO.
  - **Small images:** under 300 px on the longest side, judged first from the declared size and then from the real size.
  - **Blocked or excluded:** URLs disallowed by robots.txt, and portal hosts.
- **Classification** uses keywords in the URL path, alt, title and class. The first match wins:
  - `floor_plan`
  - `layout_plan`
  - `location_map`
  - `site_photo`
  - `amenity`
  - `elevation`
  - otherwise `other`

  Editors can correct the type.
- **Dedupe:**
  - by SHA-256 across all assets (one file is stored once);
  - by perceptual hash against every asset already linked to the project, MahaRERA plans included. MahaRERA wins: a builder copy of the same picture is recorded as a `duplicate` and not stored.
- **Storage:** stored as `official_builder`, not displayed, and linked in `project_media` with `role = asset_type`.
- **Primary image:** one primary elevation per project. Ranking:
  1. MahaRERA before builder images;
  2. display-approved before not;
  3. larger first.

  A primary an editor has set is kept.

## Perceptual hash

`src/lib/assets/phash.ts` uses **dHash**:

1. Flatten transparency onto white.
2. Convert to greyscale.
3. Resize to 9×8.
4. Compare neighbouring pixels: 64 bits, stored as 16 hex characters in `media_assets.phash`.

Two hashes **≤ 6 bits apart** (`PHASH_DUP_THRESHOLD`) are the same picture. Resized, re-encoded (JPEG/WebP) and transparent-versus-white copies stay within that distance, while different pictures differ by roughly 32 bits.

## Storage and safety

- Files are stored with `putFile` (`src/lib/storage.ts`) under `assets/logos/…` or `assets/project-images/…/<sha256>.<ext>`.
  - Locally that is `public/uploads`; with `S3_*` variables set, it is S3 or R2.
  - The key is the full SHA-256 of the content, so a not-yet-approved file cannot be guessed from a project or developer id. It is still a plain static URL once known. Use private storage if unreviewed files must not be reachable at all.
- **SVG is never stored as SVG**, because an SVG can carry script. A safe SVG is rasterised to PNG at 600 px. SVGs with script, event handlers, `foreignObject`, entities or external references are refused.
- Only PNG, JPEG, WebP, GIF (first frame, converted to PNG) and SVG are accepted, detected from magic bytes rather than headers.

## Admin → Assets (`/admin/assets`, editor)

- **Review grid.** Filter by review status (pending, approved, rejected, all), type and promoter. Each card offers:
  - **Approve for display:** only for `official_builder` / `official_regulatory`. It needs a permission or terms note and a ticked confirmation.
  - **Set primary:** elevations linked to a project; one per project.
  - **Change type.**
  - **Reject:** the asset is not displayed, is cleared as a developer logo, and is never re-assigned.
  - **Back to pending.**
  - **Delete:** removes the row and the file. A later run may fetch it again; use Reject to keep it out.
- **Logos per developer:** every approved site with its linked promoters, their logo and its review state, and the last run. **Find logo** runs one site from the page (about 30 s).
- **Coverage:** the share of company or LLP promoters with a logo (spec target ≥ 50%).
- **Fetch log:** the latest 40 decisions, covering everything stored and skipped, with the reason.

Every change is written to `audit_log`:
- `asset.approve_display`, `asset.reject`, `asset.reset_review`, `asset.delete`, `asset.set_type`, `asset.set_primary`;
- `assets.logo_run` and `assets.project_images_run` for the runs.

## Data

Migration `016_media_assets_pipeline.sql`:

- `media_assets` gains:
  - `source_url`: the image URL (spec `asset.source_url`);
  - `source_page_url`;
  - `review_status`, `reviewed_by`, `reviewed_at` and `review_note`.
- `asset_fetch_log` has one row per image URL considered. `decision` is one of:
  - `stored`, `duplicate`, `not_chosen`, `not_found`, `failed`;
  - `skipped_small`, `skipped_people`, `skipped_stock`, `skipped_icon`, `skipped_type`, `skipped_robots`;
  - `policy_excluded`.
- `source_registry` gains:
  - `developer_site_logo` and `developer_site_images` (automated);
  - `builder_social_profile` (`manual_only`).

The outcome per promoter and per project goes to `pipeline_jobs` (phase 5, agent G):

- **Promoter:** `entity_type='promoter'`, `source='developer_site_logo'`.
- **Project:** `entity_type='rera'`, `source='developer_site_images'`; `entity_id` is the project's lowest RERA ID.
- **Status:** `done`, `not_found` or `failed`.
- **Sources checked:** listed in `result_json.sources_checked`. These always include social profiles as `not_found` and portals as `policy_excluded`.

## Commands

```
npm run assets:logos                          # all approved sites
npm run assets:logos -- --site 3 --max 6
npm run assets:project-images                 # every approved project page
npm run assets:project-images -- --site 3 --project 120 --per-page 8
npx vitest run src/lib/assets                 # unit tests (offline; integration test needs TEST_DATABASE_URL)
```

## Limitations

- Classification relies on keywords: an image named `IMG_2041.jpg` with no alt text becomes `other`. People and stock detection is keyword-only too: there is no face or watermark detection, so an editor must look at every image before approving it.
- Inline `<svg>` logos (markup in the page rather than a file) and brochure PDFs (cover page) are not yet used as logo sources.
- `.ico` favicons cannot be decoded and are skipped.
- Images rendered only by JavaScript (sliders that load through XHR) are not seen, because there is no headless browser.
- Pages are only those with an approved fact. A site with no approved facts contributes a logo but no project images.
