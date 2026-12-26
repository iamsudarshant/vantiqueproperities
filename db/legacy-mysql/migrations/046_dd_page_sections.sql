-- 046: MahaRERA page sections that were read but not stored (owner request 2026-12-17: "show whole project information").
--   * Promoter Landowner rows (name, land-owner type, share type)  → rera_landowners
--   * Non-Compliance Details (complaint no., applied date, order)  → rera_non_compliance
--   * Promoter GSTIN                                               → rera_project_details.promoter_gstin
--   * Registered Agent(s): rera_agents existed but had no professional type / source file.
-- Rows are written by dd:merge from owner captures (field_provenance source_type 'project_file').

CREATE TABLE IF NOT EXISTS rera_landowners (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  rera_id        VARCHAR(20)  NOT NULL,
  name           VARCHAR(300) NOT NULL,
  owner_type     VARCHAR(120) NULL,
  share_type     VARCHAR(120) NULL,
  source_file_id BIGINT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_rl_rera (rera_id),
  CONSTRAINT fk_rl_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations (rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_rl_file FOREIGN KEY (source_file_id) REFERENCES source_files (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS rera_non_compliance (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  rera_id        VARCHAR(20)  NOT NULL,
  complaint_no   VARCHAR(60)  NULL,
  applied_on     DATE NULL,
  order_text     VARCHAR(600) NULL,
  source_file_id BIGINT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_rnc_rera (rera_id),
  CONSTRAINT fk_rnc_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations (rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_rnc_file FOREIGN KEY (source_file_id) REFERENCES source_files (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE rera_project_details ADD COLUMN IF NOT EXISTS promoter_gstin VARCHAR(15) NULL AFTER promoter_type_text;

ALTER TABLE rera_agents
  ADD COLUMN IF NOT EXISTS professional_type VARCHAR(60) NULL AFTER agent_rera_no,
  ADD COLUMN IF NOT EXISTS source_file_id BIGINT UNSIGNED NULL AFTER professional_type;
