-- 031_builders.sql
-- Builders section (owner request 2026-11-22): a builder is a brand with its own website. Its projects are the
-- MahaRERA registrations it lists on that website, whoever the legal promoter is. A project listed by two or more
-- builders is shown as a partnership / partial development. Additive only; does not change developers/brands.
-- Data: scripts/builders-import.ts (from data/builders/builders.json, the owner-approved review workbook).

CREATE TABLE IF NOT EXISTS builders (
  id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name               VARCHAR(200) NOT NULL,
  slug               VARCHAR(200) NOT NULL,
  website            VARCHAR(500) NOT NULL,
  host               VARCHAR(255) NOT NULL,          -- site host without "www." (one builder per site)
  developer_group_id BIGINT UNSIGNED NULL,           -- matching developer brand, when there is one
  checked_at         DATE NOT NULL,                  -- when the website was read
  is_published       TINYINT(1) NOT NULL DEFAULT 1,
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY ux_builders_slug (slug),
  UNIQUE KEY ux_builders_host (host),
  KEY ix_builders_name (name),
  CONSTRAINT fk_builders_group FOREIGN KEY (developer_group_id) REFERENCES developer_groups(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per builder x project. rera_ids are the registrations of the project the builder's site shows.
CREATE TABLE IF NOT EXISTS builder_projects (
  builder_id   BIGINT UNSIGNED NOT NULL,
  project_id   BIGINT UNSIGNED NOT NULL,
  rera_ids     VARCHAR(500) NOT NULL,
  site_status  ENUM('ongoing','completed','upcoming') NULL,   -- how the builder's site labels it (NULL: not labelled)
  relation     ENUM('own_promoter','name_match','different_promoter') NOT NULL,  -- MahaRERA promoter vs builder
  evidence_url VARCHAR(1000) NOT NULL,
  checked_at   DATE NOT NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (builder_id, project_id),
  KEY ix_bp_project (project_id),
  CONSTRAINT fk_bp_builder FOREIGN KEY (builder_id) REFERENCES builders(id) ON DELETE CASCADE,
  CONSTRAINT fk_bp_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
