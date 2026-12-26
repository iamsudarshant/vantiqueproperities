-- 037_media_sources.sql
-- Project images from additional trusted sources (owner request 2026-11-24, docs/IMAGE_SOURCES.md):
-- the importer (apps/web/scripts/images/import.ts) records every candidate image it finds — where it came from,
-- how it was matched to the project, its licence and attribution — and queues it for review in
-- Admin → Media sources (/admin/media-sources).
--
--   media_source_runs        one row per --apply run (dry runs write nothing).
--   media_source_candidates  one row per (project, image URL). The stored file is a media_assets row (media_id):
--                            open-licence images are stored with rights 'link_only' (never public) until an editor
--                            approves them, which switches rights to the proposed 'cc_licence' / 'public_domain'.
--                            Developer-website images (owner-attested permission) are stored 'official_builder'.
-- Rows are never deleted: rejected / duplicate / skipped rows stay so later runs do not re-queue the same image.
-- Additive and re-runnable. Rollback: db/rollback/037_media_sources_down.sql (run `npm run db:backup` first).

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS media_source_runs (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  started_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at   DATETIME NULL,
  actor_id      BIGINT UNSIGNED NULL,
  args_json     LONGTEXT NULL CHECK (args_json IS NULL OR JSON_VALID(args_json)),
  summary_json  LONGTEXT NULL CHECK (summary_json IS NULL OR JSON_VALID(summary_json)),
  CONSTRAINT fk_msr_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS media_source_candidates (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id        BIGINT UNSIGNED NOT NULL,
  source            ENUM('developer_site','developer_youtube','brochure_pdf','wikimedia_commons','openverse','mapillary') NOT NULL,
  -- How the image is tied to THIS project: approved_fact_page, osm_element_tag, wikidata_item, brochure_attached, …
  match_basis       VARCHAR(60) NOT NULL,
  match_ref         VARCHAR(1000) NULL,
  match_confidence  DECIMAL(3,2) NULL,
  image_url         VARCHAR(1000) NOT NULL,
  url_hash          CHAR(64) AS (SHA2(image_url, 256)) PERSISTENT,
  page_url          VARCHAR(1000) NULL,
  title             VARCHAR(300) NULL,
  licence           VARCHAR(200) NULL,
  licence_url       VARCHAR(500) NULL,
  author            VARCHAR(300) NULL,
  attribution       VARCHAR(500) NULL,
  proposed_rights   ENUM('official_builder','cc_licence','public_domain') NOT NULL,
  status            ENUM('pending','approved','rejected','duplicate','skipped','failed') NOT NULL DEFAULT 'pending',
  status_reason     VARCHAR(500) NULL,
  media_id          BIGINT UNSIGNED NULL,
  duplicate_of      BIGINT UNSIGNED NULL,
  width             INT NULL,
  height            INT NULL,
  sha256            CHAR(64) NULL,
  phash             CHAR(16) NULL,
  run_id            BIGINT UNSIGNED NULL,
  reviewed_by       BIGINT UNSIGNED NULL,
  reviewed_at       DATETIME NULL,
  review_note       VARCHAR(500) NULL,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY ux_msc_project_url (project_id, url_hash),
  KEY ix_msc_status (status, source),
  KEY ix_msc_media (media_id),
  KEY ix_msc_run (run_id),
  CONSTRAINT fk_msc_project FOREIGN KEY (project_id) REFERENCES projects(id),
  CONSTRAINT fk_msc_media FOREIGN KEY (media_id) REFERENCES media_assets(id) ON DELETE SET NULL,
  CONSTRAINT fk_msc_dup FOREIGN KEY (duplicate_of) REFERENCES media_assets(id) ON DELETE SET NULL,
  CONSTRAINT fk_msc_run FOREIGN KEY (run_id) REFERENCES media_source_runs(id) ON DELETE SET NULL,
  CONSTRAINT fk_msc_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Source registry entries (same table and pattern as 016), so pipeline outcomes can name the sources checked.
INSERT INTO source_registry (code, name, base_url, agent, access, notes, last_checked_at) VALUES
('media_developer_site', 'Project images from official developer pages (og:image, gallery, JSON-LD)', NULL, 'G', 'automated',
 'Pages of approved fact_candidates on approved developer_sites only; robots.txt honoured for page and image. Owner-attested permission (2026-11-17): stored official_builder and approved for display with that note.', UTC_TIMESTAMP()),
('media_developer_youtube', 'Thumbnails of YouTube videos embedded on official developer pages', 'https://i.ytimg.com/', 'G', 'automated',
 'Only videos embedded on an approved official page (or an OSM image tag pointing at one). Thumbnail only; queued for editor review.', UTC_TIMESTAMP()),
('media_brochure_pdf', 'Images embedded in brochure PDFs already stored in the app', NULL, 'G', 'automated',
 'unpdf + sharp; embedded image objects only (no page rasterising). Queued for editor review.', UTC_TIMESTAMP()),
('media_wikimedia_commons', 'Wikimedia Commons photos linked from OSM tags / Wikidata P18 of the matched building', 'https://commons.wikimedia.org/', 'G', 'automated',
 'Article pages only (robots.txt disallows /w/api.php, /wiki/Special: and query.wikidata.org/sparql). CC0 / PD / CC BY / CC BY-SA only; stored link_only until an editor approves.', UTC_TIMESTAMP()),
('media_openverse', 'Openverse API (CC images)', 'https://api.openverse.org/', 'G', 'policy_excluded',
 'robots.txt (checked 2026-11-24) disallows /v1/images/ for all user agents. The importer checks robots.txt on every run and skips.', UTC_TIMESTAMP()),
('media_mapillary', 'Mapillary street-level imagery (CC BY-SA 4.0)', 'https://graph.mapillary.com/', 'G', 'policy_excluded',
 'Needs MAPILLARY_TOKEN; robots.txt of graph.mapillary.com (checked 2026-11-24) disallows / for all user agents, so the importer skips it.', UTC_TIMESTAMP()),
('media_maharera_photos', 'MahaRERA project photos', 'https://maharera.maharashtra.gov.in/', 'G', 'blocked_captcha',
 'Portal answers 403 to automation and search is CAPTCHA-protected. Manual route: an agent downloads from the portal and uploads in Admin -> Projects with rights official_regulatory.', UTC_TIMESTAMP())
ON DUPLICATE KEY UPDATE name = VALUES(name), access = VALUES(access), notes = VALUES(notes), last_checked_at = VALUES(last_checked_at);
