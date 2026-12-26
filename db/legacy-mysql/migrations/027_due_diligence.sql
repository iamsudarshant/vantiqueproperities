-- 027_due_diligence.sql
-- Due-diligence pipeline (docs/DUE_DILIGENCE_SPEC.md).
--  L1 (original file evidence, append-only): source_files, file_extractions, extracted_fields.
--  L2 (external research): research_findings (plus existing legal_records / promoter_charges / location_candidates).
--  L3 (verified values): existing rera_* tables, written only by the merge step (apps/web/src/lib/dd/merge.ts);
--     new rera_encumbrances / rera_promoter_persons for sections that had no table.
--  Reports: risk_assessments (history kept; a new version only when the inputs hash changes).
-- Everything here is additive: new tables, new nullable columns, ENUMs widened (never narrowed).

-- ---------------------------------------------------------------------------
-- Sources
-- ---------------------------------------------------------------------------
INSERT IGNORE INTO sources (code, name, kind, url, licence, attribution, default_confidence, notes) VALUES
('project_file', 'Owner-supplied project files (/projects folder)', 'import_file', NULL, NULL,
 'Maharashtra Real Estate Regulatory Authority (MahaRERA) public project view, captured by the owner', 'indicative',
 'Full-page screenshots / documents placed in VPapp/projects by the owner. Values are transcribed (vision / OCR) into extracted_fields (L1) and merged into rera_* by the due-diligence merge step with source_type=project_file.'),
('maharera_screenshot', 'MahaRERA page coordinates (owner screenshot)', 'registry', 'https://maharerait.maharashtra.gov.in/', NULL,
 'Maharashtra Real Estate Regulatory Authority (MahaRERA)', 'indicative',
 'Latitude/longitude printed on the MahaRERA project page, read from an owner screenshot. Proposed as a location candidate only when inside MMR and within 2 km of the village/pincode/locality centroid.');

INSERT IGNORE INTO source_registry (code, name, base_url, agent, access, notes, last_checked_at) VALUES
('project_files', 'Owner-supplied project files (/projects)', NULL, 'A', 'automated',
 'Local files supplied by the owner (MahaRERA page screenshots today; PDF/Office documents supported). Read locally; nothing is fetched.', UTC_TIMESTAMP());

-- ---------------------------------------------------------------------------
-- L1: inventory of every file under VPapp/projects
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS source_files (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rel_path         VARCHAR(700) NOT NULL,                 -- relative to VPapp/projects, forward slashes
  ext              VARCHAR(16) NOT NULL,
  kind             ENUM('image','pdf','document','spreadsheet','text','archive','other') NOT NULL,
  bytes            BIGINT UNSIGNED NOT NULL,
  sha256           CHAR(64) NOT NULL,
  mtime            DATETIME NULL,                         -- UTC
  duplicate_of     BIGINT UNSIGNED NULL,                  -- first file with the same sha256
  classification   VARCHAR(60) NULL,                      -- e.g. maharera_project_page, unknown_image, pdf_document
  view_id          VARCHAR(20) NULL,                      -- MahaRERA public view id parsed from the name (e.g. 36232)
  status           ENUM('new','processed','failed','manual_review','duplicate','skipped','missing') NOT NULL DEFAULT 'new',
  needs_recapture  TINYINT(1) NOT NULL DEFAULT 0,         -- e.g. rows hidden by the floating MahaRERA banner
  recapture_reason VARCHAR(500) NULL,
  error            VARCHAR(1000) NULL,
  related_rera_id  VARCHAR(20) NULL,                      -- registration number read from the file (only join key)
  first_seen       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  processed_at     DATETIME NULL,
  UNIQUE KEY uq_sf_path (rel_path(255)),
  KEY ix_sf_sha (sha256),
  KEY ix_sf_rera (related_rera_id),
  KEY ix_sf_status (status),
  CONSTRAINT fk_sf_dup FOREIGN KEY (duplicate_of) REFERENCES source_files(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per file x engine run. Append-only: identical reruns hit the unique key and are no-ops.
CREATE TABLE IF NOT EXISTS file_extractions (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  file_id           BIGINT UNSIGNED NOT NULL,
  engine            ENUM('claude-session','claude-verifier','tesseract','claude-vision','pdf-text','docx','xlsx') NOT NULL,
  engine_version    VARCHAR(60) NOT NULL,
  status            ENUM('ok','partial','failed','skipped') NOT NULL,
  payload           LONGTEXT NULL CHECK (payload IS NULL OR JSON_VALID(payload)),   -- SCHEMA.md shape
  payload_sha       CHAR(64) NOT NULL,
  source_name       VARCHAR(300) NULL,                    -- e.g. data/projects-extract/json/36232_copy.json
  ocr_text          LONGTEXT NULL,
  unreadable_count  INT UNSIGNED NOT NULL DEFAULT 0,
  registration_no   VARCHAR(20) NULL,
  error             VARCHAR(1000) NULL,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fe_run (file_id, engine, engine_version, payload_sha),
  KEY ix_fe_reg (registration_no),
  CONSTRAINT fk_fe_file FOREIGN KEY (file_id) REFERENCES source_files(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every leaf value of an extraction: verbatim original + normalized value. original_value is never updated;
-- only the review columns (verification_status, verified_by, verified_at, note) change.
CREATE TABLE IF NOT EXISTS extracted_fields (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  extraction_id        BIGINT UNSIGNED NOT NULL,
  file_id              BIGINT UNSIGNED NOT NULL,
  field_path           VARCHAR(255) NOT NULL,             -- e.g. units.rows[3].carpetAreaSqm
  section              VARCHAR(60) NOT NULL,
  original_value       TEXT NULL,
  normalized_value     TEXT NULL,
  unit                 VARCHAR(20) NULL,
  tile_or_page         VARCHAR(20) NULL,
  confidence           DECIMAL(3,2) NOT NULL,
  is_sensitive         TINYINT(1) NOT NULL DEFAULT 0,     -- bank account numbers etc.: L1 only, never in dossiers
  verification_status  ENUM('unverified','verified','conflict','manual_review','rejected') NOT NULL DEFAULT 'unverified',
  verified_by          BIGINT UNSIGNED NULL,
  verified_at          DATETIME NULL,
  note                 VARCHAR(1000) NULL,
  UNIQUE KEY uq_ef (extraction_id, field_path),
  KEY ix_ef_file (file_id, verification_status),
  KEY ix_ef_status (verification_status),
  CONSTRAINT fk_ef_ext FOREIGN KEY (extraction_id) REFERENCES file_extractions(id) ON DELETE CASCADE,
  CONSTRAINT fk_ef_file FOREIGN KEY (file_id) REFERENCES source_files(id) ON DELETE CASCADE,
  CONSTRAINT fk_ef_user FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- L2: external research findings (always with a source URL / name and date)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS research_findings (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id        VARCHAR(20) NULL,
  developer_id   BIGINT UNSIGNED NULL,
  finding_type   VARCHAR(60) NOT NULL,                  -- court_case, insolvency, charge, location_check, news, ...
  nature         ENUM('allegation','pending','established','informational') NOT NULL,
  severity       ENUM('info','low','medium','high','critical') NOT NULL DEFAULT 'info',
  adverse        TINYINT(1) NOT NULL DEFAULT 0,         -- established + adverse = deal-breaker (risk engine)
  title          VARCHAR(400) NOT NULL,
  detail         TEXT NULL,
  source_url     VARCHAR(1000) NULL,
  source_name    VARCHAR(200) NOT NULL,
  fetched_at     DATETIME NOT NULL,
  review_status  ENUM('pending','accepted','rejected') NOT NULL DEFAULT 'pending',
  reviewed_by    BIGINT UNSIGNED NULL,
  reviewed_at    DATETIME NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_rf_rera (rera_id, review_status),
  KEY ix_rf_dev (developer_id, review_status),
  CONSTRAINT chk_rf_target CHECK (rera_id IS NOT NULL OR developer_id IS NOT NULL),
  CONSTRAINT chk_rf_cite CHECK (source_url IS NOT NULL OR CHAR_LENGTH(source_name) > 0),
  CONSTRAINT fk_rf_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_rf_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE,
  CONSTRAINT fk_rf_user FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Reports
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS risk_assessments (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id         VARCHAR(20) NOT NULL,
  version         INT UNSIGNED NOT NULL,
  engine_version  VARCHAR(20) NOT NULL,
  computed_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  total_score     DECIMAL(5,2) NOT NULL,
  band            ENUM('Low','Moderate','High','Very High','Critical') NOT NULL,
  coverage        DECIMAL(4,3) NOT NULL,
  verdict         ENUM('BUY','BUY WITH CAUTION','HOLD','DO NOT BUY') NOT NULL,
  categories      LONGTEXT NOT NULL CHECK (JSON_VALID(categories)),
  report          LONGTEXT NOT NULL CHECK (JSON_VALID(report)),
  inputs_hash     CHAR(64) NOT NULL,
  UNIQUE KEY uq_ra_version (rera_id, version),
  KEY ix_ra_hash (rera_id, inputs_hash),
  CONSTRAINT fk_rka_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Registrations found in files but not in rera_registrations: reported for admin review, never auto-created.
CREATE TABLE IF NOT EXISTS dd_new_project_candidates (
  registration_no  VARCHAR(20) PRIMARY KEY,
  project_name     VARCHAR(400) NULL,
  promoter_name    VARCHAR(400) NULL,
  file_ids         VARCHAR(500) NOT NULL,
  status           ENUM('pending','created','dismissed') NOT NULL DEFAULT 'pending',
  first_seen       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- L3 additions for sections that had no table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rera_encumbrances (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id              VARCHAR(20) NOT NULL,
  asset_details        VARCHAR(400) NULL,
  lender               VARCHAR(300) NULL,
  charge_holder        VARCHAR(300) NULL,
  secured_amount       BIGINT NULL,
  secured_amount_raw   VARCHAR(60) NULL,
  available_in_cersai  TINYINT(1) NULL,
  source_file_id       BIGINT UNSIGNED NULL,
  created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_renc_rera (rera_id),
  CONSTRAINT fk_renc_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_renc_file FOREIGN KEY (source_file_id) REFERENCES source_files(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Directors / partners / members as printed on the MahaRERA page. The page shows names without DIN, and
-- directors.din is a NOT NULL 8-digit key, so name-only rows live here; rows with a DIN also go to directors.
CREATE TABLE IF NOT EXISTS rera_promoter_persons (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id         VARCHAR(20) NOT NULL,
  developer_id    BIGINT UNSIGNED NULL,
  name            VARCHAR(300) NOT NULL,
  designation     VARCHAR(120) NULL,
  din             CHAR(8) NULL,
  source_file_id  BIGINT UNSIGNED NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rpp (rera_id, name(150), designation),
  KEY ix_rpp_dev (developer_id),
  CONSTRAINT fk_rpp_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_rpp_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE SET NULL,
  CONSTRAINT fk_rpp_file FOREIGN KEY (source_file_id) REFERENCES source_files(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Additive columns / widened ENUMs on existing tables
-- ---------------------------------------------------------------------------
ALTER TABLE field_provenance
  MODIFY COLUMN extraction_method ENUM('html','api','pdf_text','pdf_ocr','manual','import','image_vision','image_ocr') NULL,
  ADD COLUMN IF NOT EXISTS source_type VARCHAR(40) NULL AFTER source_name,
  ADD COLUMN IF NOT EXISTS source_file_id BIGINT UNSIGNED NULL AFTER source_type,
  ADD COLUMN IF NOT EXISTS source_tile VARCHAR(20) NULL AFTER source_file_id,
  ADD KEY IF NOT EXISTS ix_prov_file (source_file_id);

ALTER TABLE location_candidates
  MODIFY COLUMN method ENUM('osm_name_match','geocoder','admin','maharera_screenshot') NOT NULL;

ALTER TABLE litigation
  MODIFY COLUMN entry_kind ENUM('csv_import','manual','automated','project_file') NULL,
  ADD COLUMN IF NOT EXISTS source_file_id BIGINT UNSIGNED NULL;

ALTER TABLE rera_documents
  ADD COLUMN IF NOT EXISTS source_file_id BIGINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS source_section VARCHAR(60) NULL,
  ADD COLUMN IF NOT EXISTS doc_type_raw VARCHAR(200) NULL;

ALTER TABLE rera_project_details
  ADD COLUMN IF NOT EXISTS project_status_text VARCHAR(60) NULL,
  ADD COLUMN IF NOT EXISTS promoter_type_text VARCHAR(80) NULL,
  ADD COLUMN IF NOT EXISTS planning_authority_full_name VARCHAR(300) NULL,
  ADD COLUMN IF NOT EXISTS street VARCHAR(300) NULL,
  ADD COLUMN IF NOT EXISTS locality VARCHAR(160) NULL,
  ADD COLUMN IF NOT EXISTS taluka VARCHAR(160) NULL,
  ADD COLUMN IF NOT EXISTS district VARCHAR(160) NULL,
  ADD COLUMN IF NOT EXISTS pincode CHAR(6) NULL,
  ADD COLUMN IF NOT EXISTS landowner_types VARCHAR(300) NULL,
  ADD COLUMN IF NOT EXISTS conveyance_legal_entity VARCHAR(300) NULL,
  ADD COLUMN IF NOT EXISTS conveyance_legal_society VARCHAR(300) NULL;
