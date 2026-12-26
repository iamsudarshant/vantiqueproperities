-- 029_developer_mapping.sql
-- Developer (brand) mapping review state + per-project developer overrides (owner request 2026-11-18).
-- Additive only. See docs/ENTITIES.md ("Developer mapping").
--
-- brand_links.status: 'suggested' links are kept for editors but are NOT used by public pages;
-- 'confirmed' links make the brand the public developer of the promoter's projects (developer directory, developer
-- pages, project pages). Map badges still follow developers.group_id as before.
ALTER TABLE brand_links
  ADD COLUMN IF NOT EXISTS status ENUM('suggested','confirmed') NOT NULL DEFAULT 'suggested' AFTER method,
  ADD COLUMN IF NOT EXISTS confirmed_by BIGINT UNSIGNED NULL AFTER status,
  ADD COLUMN IF NOT EXISTS confirmed_at DATETIME NULL AFTER confirmed_by,
  ADD KEY IF NOT EXISTS ix_bl_dev_status (developer_id, status, unlinked_at);

-- Backfill: links an editor confirmed one by one in Admin -> Promoters -> Brands (method 'suggestion', with a user)
-- are confirmed. Rule-based seed links ('seed') stay 'suggested' until an editor confirms them.
UPDATE brand_links
   SET status = 'confirmed', confirmed_by = linked_by, confirmed_at = linked_at
 WHERE status = 'suggested' AND method IN ('suggestion','manual') AND linked_by IS NOT NULL AND unlinked_at IS NULL;

-- A single project that belongs to a different developer (brand) than its promoter's default.
-- Editor-made, so always confirmed; removing the row restores the default. Audited (brand.override_set / _remove).
CREATE TABLE IF NOT EXISTS project_developer_overrides (
  project_id  BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  group_id    BIGINT UNSIGNED NOT NULL,
  note        VARCHAR(1000) NOT NULL,
  created_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_pdo_group (group_id),
  CONSTRAINT fk_pdo_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pdo_group FOREIGN KEY (group_id) REFERENCES developer_groups(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Directory search by first letter / name on the developer list.
ALTER TABLE developer_groups ADD KEY IF NOT EXISTS ix_dg_name (name);
