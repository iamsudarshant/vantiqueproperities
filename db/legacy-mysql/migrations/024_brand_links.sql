-- 024_brand_links.sql
-- Brand linking: legal entities (promoters / SPVs) that market under one brand share a developer_groups row,
-- so every project of the brand gets one map badge. See docs/ENTITIES.md ("Brand linking").
--
-- A brand group is an ordinary developer_groups row that is NOT in resolver_groups, so the entity resolver
-- never changes or deletes it; linked developers get group_match_method = 'manual', so the resolver keeps them.

-- developer_groups rows that are brands (made by editors or the owner-approved seed).
CREATE TABLE IF NOT EXISTS brand_groups (
  group_id    BIGINT UNSIGNED PRIMARY KEY,
  brand_token VARCHAR(80) NULL,                   -- e.g. 'MARATHON' (first word that identifies the brand)
  created_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY ux_bg_token (brand_token),
  CONSTRAINT fk_bg_group FOREIGN KEY (group_id) REFERENCES developer_groups(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per link of a promoter to a brand. Unlinking keeps the row (unlinked_at) and restores the
-- promoter's previous group from prev_*; the full trail is also in audit_log and record_history.
CREATE TABLE IF NOT EXISTS brand_links (
  id                    BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  group_id              BIGINT UNSIGNED NOT NULL,
  developer_id          BIGINT UNSIGNED NOT NULL,
  evidence              VARCHAR(1000) NOT NULL,     -- URL or note (required)
  confidence            DECIMAL(3,2) NOT NULL,
  method                ENUM('manual','suggestion','seed') NOT NULL,
  prev_group_id         BIGINT UNSIGNED NULL,
  prev_match_method     VARCHAR(10) NULL,
  prev_match_confidence DECIMAL(3,2) NULL,
  linked_by             BIGINT UNSIGNED NULL,
  linked_at             DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  unlinked_by           BIGINT UNSIGNED NULL,
  unlinked_at           DATETIME NULL,
  unlink_note           VARCHAR(500) NULL,
  KEY ix_bl_dev (developer_id, unlinked_at),
  KEY ix_bl_group (group_id, unlinked_at),
  CONSTRAINT fk_bl_group FOREIGN KEY (group_id) REFERENCES developer_groups(id) ON DELETE CASCADE,
  CONSTRAINT fk_bl_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Suggestions an editor rejected (not shown again).
CREATE TABLE IF NOT EXISTS brand_suggestion_dismissals (
  suggestion_id VARCHAR(120) NOT NULL,
  developer_id  BIGINT UNSIGNED NOT NULL,
  dismissed_by  BIGINT UNSIGNED NULL,
  dismissed_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (suggestion_id, developer_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
