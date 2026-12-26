-- 039_field_editing.sql
-- Field editing by staff (owner request 2026-12-16). Additive and re-runnable; deletes nothing.
--  * project_contacts: site contacts (Sales Manager, Resource Team, Site Head…). STAFF ONLY: never read by any
--    public page, API, export or the assistant.
--  * project_configurations: structured unit types (1RK … 5 BHK, shop, office…), "converted" units and "jodi"
--    (combined) units. `label` stays the display text (generated from these columns for new rows).
--  * project_media.title: a caption / document title per project. The document or photo type is `role`.
--  * media_assets: video processing state (compression runs after upload), duration, poster frame and the size
--    before compression.
--  * projects.created_by: who added a manual project (projects without a MahaRERA registration).

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS project_contacts (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id   BIGINT UNSIGNED NOT NULL,
  role         ENUM('sales_manager','resource_team','site_head','crm','channel_partner','marketing','reception','other') NOT NULL,
  name         VARCHAR(160) NOT NULL,
  designation  VARCHAR(160) NULL,
  phone        VARCHAR(20) NULL,      -- normalised, e.g. +919876543210
  alt_phone    VARCHAR(20) NULL,
  email        VARCHAR(254) NULL,
  notes        VARCHAR(500) NULL,
  is_primary   TINYINT(1) NOT NULL DEFAULT 0,
  created_by   BIGINT UNSIGNED NULL,
  updated_by   BIGINT UNSIGNED NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_pcon_project (project_id, role),
  CONSTRAINT fk_pcon_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pcon_created FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_pcon_updated FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE project_configurations
  ADD COLUMN IF NOT EXISTS config_type     ENUM('standard','converted','jodi') NOT NULL DEFAULT 'standard' AFTER label,
  ADD COLUMN IF NOT EXISTS unit_type       VARCHAR(20) NULL AFTER config_type,      -- '2BHK', '1RK', 'SHOP'…
  ADD COLUMN IF NOT EXISTS converted_from  VARCHAR(20) NULL AFTER unit_type,       -- converted: the original type
  ADD COLUMN IF NOT EXISTS jodi_units      VARCHAR(60) NULL AFTER converted_from,  -- jodi: '1BHK+2BHK'
  ADD COLUMN IF NOT EXISTS units_available INT NULL AFTER price_max_inr,
  ADD COLUMN IF NOT EXISTS notes           VARCHAR(300) NULL AFTER units_available,
  ADD COLUMN IF NOT EXISTS updated_by      BIGINT UNSIGNED NULL AFTER retrieved_at;

ALTER TABLE project_media
  ADD COLUMN IF NOT EXISTS title    VARCHAR(200) NULL AFTER role,
  ADD COLUMN IF NOT EXISTS added_by BIGINT UNSIGNED NULL AFTER sort,
  ADD COLUMN IF NOT EXISTS added_at DATETIME NULL AFTER added_by;

ALTER TABLE media_assets
  ADD COLUMN IF NOT EXISTS processing_status ENUM('ready','processing','failed') NOT NULL DEFAULT 'ready' AFTER kind,
  ADD COLUMN IF NOT EXISTS processing_error  VARCHAR(500) NULL AFTER processing_status,
  ADD COLUMN IF NOT EXISTS original_bytes    BIGINT NULL AFTER bytes,
  ADD COLUMN IF NOT EXISTS duration_s        DECIMAL(9,2) NULL AFTER original_bytes,
  ADD COLUMN IF NOT EXISTS poster_key        VARCHAR(500) NULL AFTER storage_key,
  ADD COLUMN IF NOT EXISTS incoming_key      VARCHAR(500) NULL AFTER poster_key;  -- private upload awaiting compression

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS created_by BIGINT UNSIGNED NULL;
