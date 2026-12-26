-- 016_media_assets_pipeline.sql
-- Agent G (Media & Logo), see docs/ASSETS.md.
--  * media_assets: the spec's asset.source_url (image URL) and the page it was found on, plus an editor review state.
--    Display is still governed by the generated is_public column (011): official_builder / official_regulatory
--    assets are public only once an editor sets display_approved = 1.
--  * asset_fetch_log: one row per image URL considered by the logo / project-image runs, including everything
--    that was skipped and why (people/stock keywords, too small, robots.txt, duplicates, portals…).
--  * source_registry rows so pipeline_jobs can record per-promoter / per-project outcomes with the sources checked.

SET NAMES utf8mb4;

ALTER TABLE media_assets
  ADD COLUMN source_url VARCHAR(1000) NULL AFTER source_name,
  ADD COLUMN source_page_url VARCHAR(1000) NULL AFTER source_url,
  ADD COLUMN review_status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending' AFTER display_approved,
  ADD COLUMN reviewed_by BIGINT UNSIGNED NULL AFTER review_status,
  ADD COLUMN reviewed_at DATETIME NULL AFTER reviewed_by,
  ADD COLUMN review_note VARCHAR(500) NULL AFTER reviewed_at,
  ADD KEY ix_ma_review (review_status, asset_type),
  ADD CONSTRAINT fk_ma_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL;

-- Existing rows that are already displayable count as reviewed.
UPDATE media_assets SET review_status = 'approved' WHERE is_public = 1;

CREATE TABLE asset_fetch_log (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  run_kind     ENUM('logo','project_images') NOT NULL,
  site_id      BIGINT UNSIGNED NULL,
  developer_id BIGINT UNSIGNED NULL,
  project_id   BIGINT UNSIGNED NULL,
  page_url     VARCHAR(1000) NULL,
  image_url    VARCHAR(1000) NULL,
  decision     ENUM('stored','duplicate','skipped_small','skipped_people','skipped_stock','skipped_icon','skipped_type',
                    'skipped_robots','policy_excluded','failed','not_found','not_chosen') NOT NULL,
  reason       VARCHAR(500) NULL,
  media_id     BIGINT UNSIGNED NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_afl_kind (run_kind, decision),
  KEY ix_afl_site (site_id),
  KEY ix_afl_project (project_id),
  KEY ix_afl_created (created_at),
  CONSTRAINT fk_afl_site FOREIGN KEY (site_id) REFERENCES developer_sites(id) ON DELETE SET NULL,
  CONSTRAINT fk_afl_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE SET NULL,
  CONSTRAINT fk_afl_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_afl_media FOREIGN KEY (media_id) REFERENCES media_assets(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO source_registry (code, name, base_url, agent, access, notes, last_checked_at) VALUES
('developer_site_logo', 'Builder logo from the official website (header, favicon, og:image, JSON-LD)', NULL, 'G', 'automated',
 'Approved developer_sites only; robots.txt honoured for the page AND each image URL. Stored as official_builder, not displayed until an editor approves.', UTC_TIMESTAMP()),
('developer_site_images', 'Project images from official website pages matched to a project', NULL, 'G', 'automated',
 'Pages of approved fact_candidates only. People / stock / tiny images skipped; deduped by perceptual hash; official_builder, not displayed until approved.', UTC_TIMESTAMP()),
('builder_social_profile', 'Builder official social / Google Business profile', NULL, 'G', 'manual_only',
 'Not automatable (logins and platform terms). Recorded as not_found by the automated runs; an editor may upload with permission.', UTC_TIMESTAMP())
ON DUPLICATE KEY UPDATE name = VALUES(name), notes = VALUES(notes);
