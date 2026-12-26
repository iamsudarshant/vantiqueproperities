-- 013_entity_resolution.sql
-- Agents C (Entity Resolver) and D (Corporate Registry). See docs/ENTITIES.md.
-- New tables only; developers / developer_groups / promoter_* come from 001 and 011.

-- One row per resolver run (stats for the report and the admin page).
CREATE TABLE IF NOT EXISTS entity_resolution_runs (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  started_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at  DATETIME NULL,
  dry_run      TINYINT(1) NOT NULL DEFAULT 0,
  stats_json   LONGTEXT NULL CHECK (stats_json IS NULL OR JSON_VALID(stats_json))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Legal-entity cluster per developer row (the spec's promoter_id). Rows that are spelling variants
-- of one legal entity share entity_key. Rebuilt by every run; developers rows are never merged.
CREATE TABLE IF NOT EXISTS promoter_entities (
  developer_id    BIGINT UNSIGNED PRIMARY KEY,
  entity_key      VARCHAR(320) NOT NULL,          -- 'cin:<CIN>' or 'name:<normalised key>'
  canonical_name  VARCHAR(300) NOT NULL,
  normalised_name VARCHAR(300) NOT NULL,          -- this row's own normalised name
  run_id          BIGINT UNSIGNED NULL,
  KEY ix_pe_entity (entity_key),
  CONSTRAINT fk_pe_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE,
  CONSTRAINT fk_pe_run FOREIGN KEY (run_id) REFERENCES entity_resolution_runs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- developer_groups rows created and maintained by the resolver. Groups not listed here (made by hand)
-- are never changed or deleted by the resolver, and developers with group_match_method='manual' keep their group.
CREATE TABLE IF NOT EXISTS resolver_groups (
  group_id    BIGINT UNSIGNED PRIMARY KEY,
  kind        ENUM('legal_entity','builder_group') NOT NULL,
  run_id      BIGINT UNSIGNED NULL,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_rg_group FOREIGN KEY (group_id) REFERENCES developer_groups(id) ON DELETE CASCADE,
  CONSTRAINT fk_rg_run FOREIGN KEY (run_id) REFERENCES entity_resolution_runs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every CIN / LLPIN / PAN claim for a developer row, with its source. developers.cin_or_llpin is UNIQUE,
-- so a second spelling variant of the same company cannot hold the same CIN there; the claim lives here
-- and becomes "shared_cin" evidence for the resolver.
CREATE TABLE IF NOT EXISTS promoter_identifiers (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  developer_id  BIGINT UNSIGNED NOT NULL,
  kind          ENUM('cin','llpin','pan') NOT NULL,
  value         VARCHAR(25) NOT NULL,
  source_note   VARCHAR(1000) NOT NULL,
  confidence    DECIMAL(3,2) NOT NULL,
  extraction_method ENUM('api','manual') NOT NULL,
  created_by    BIGINT UNSIGNED NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pi (developer_id, kind, value),
  KEY ix_pi_value (kind, value),
  CONSTRAINT fk_pi_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE,
  CONSTRAINT fk_pi_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Provenance sources for field_provenance.source_id.
INSERT INTO sources (code, name, kind, url, licence, attribution, default_confidence, notes) VALUES
('entity_resolver', 'Entity resolver (derived from registry promoter names)', 'registry_derived', NULL, NULL, NULL, 'indicative',
 'Promoter type inferred from the registered promoter name by rule (Private Limited/Limited → company, LLP → llp, …). Groups formed from evidence recorded in developer_groups.linking_evidence_json.'),
('mca_licensed', 'MCA company master data (licensed provider)', 'government', 'https://www.mca.gov.in/', NULL, 'Ministry of Corporate Affairs data via a licensed provider', 'verified',
 'The MCA portal is CAPTCHA-gated and is never automated. Used only with a licensed provider configured through MCA_PROVIDER_URL / MCA_PROVIDER_KEY.')
ON DUPLICATE KEY UPDATE code = code;
