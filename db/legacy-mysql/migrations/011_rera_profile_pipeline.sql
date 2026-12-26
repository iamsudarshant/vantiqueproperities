-- 011_rera_profile_pipeline.sql
-- Data model for the "MahaRERA Project Enrichment — Multi-Agent" spec (prompt/rera_enrichment_multi_agent_prompt.md),
-- mapped onto the existing structure:
--   spec.project        -> rera_registrations (registry core) + projects (marketed project) + rera_project_details (new)
--   spec.promoter       -> developers (legal entity, extended here)      spec.builder_group -> developer_groups
--   spec.asset          -> media_assets (extended here)                  spec.conflict_log  -> conflict_log (new)
--   spec.job            -> pipeline_jobs (new)                           provenance         -> field_provenance (extended)
-- RERA number (rera_registrations.rera_id) is the primary key for every project-level record.

-- ---------------------------------------------------------------------------
-- Provenance: numeric confidence (0–1) + extraction method, alongside the existing confidence class.
-- ---------------------------------------------------------------------------
ALTER TABLE field_provenance
  ADD COLUMN confidence_score DECIMAL(3,2) NULL AFTER confidence,
  ADD COLUMN extraction_method ENUM('html','api','pdf_text','pdf_ocr','manual','import') NULL AFTER confidence_score,
  ADD COLUMN source_name VARCHAR(200) NULL AFTER source_id;

-- ---------------------------------------------------------------------------
-- Source registry: what each source may be used for (policy + observed access).
-- ---------------------------------------------------------------------------
CREATE TABLE source_registry (
  code            VARCHAR(64) PRIMARY KEY,
  name            VARCHAR(200) NOT NULL,
  base_url        VARCHAR(500) NULL,
  agent           VARCHAR(4) NOT NULL,                -- A,B,C,D,E,F,G,H,Q (spec agents)
  access          ENUM('automated','manual_only','licensed_only','blocked_captcha','blocked_auth','policy_excluded') NOT NULL,
  notes           TEXT NULL,
  last_checked_at DATETIME NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO source_registry (code, name, base_url, agent, access, notes, last_checked_at) VALUES
('askrera_csv', 'AskRera MahaRERA CSV (CC BY 4.0)', 'https://askrera.com/data/maharera-registered-projects/', 'A', 'automated', 'Project-level registry fields only (status, dates, units, promoter, district/taluka/pincode).', UTC_TIMESTAMP()),
('maharera_portal', 'MahaRERA project pages (maharerait)', 'https://maharerait.maharashtra.gov.in/', 'A', 'manual_only', 'Details are behind a JS app; robots.txt returns 403; no documented public API. No reverse engineering of private endpoints, no CAPTCHA bypass (spec rules 5–6). Capture manually from the official page or via an official data release.', UTC_TIMESTAMP()),
('maharera_documents', 'MahaRERA uploaded documents (QPR, CC/OC, plans)', NULL, 'B', 'manual_only', 'Editors download from the official page and upload here; text extracted locally.', UTC_TIMESTAMP()),
('mca', 'MCA company master data', 'https://www.mca.gov.in/', 'D', 'licensed_only', 'Portal is CAPTCHA-gated; use a licensed aggregator API (credentials required) or manual entry.', UTC_TIMESTAMP()),
('ecourts', 'eCourts (district courts)', 'https://services.ecourts.gov.in/', 'E', 'blocked_captcha', 'CAPTCHA on case search; manual review or licensed legal-data provider.', UTC_TIMESTAMP()),
('bombay_hc', 'Bombay High Court', 'https://bombayhighcourt.nic.in/', 'E', 'blocked_captcha', 'Manual or licensed provider.', UTC_TIMESTAMP()),
('nclt_ibbi', 'NCLT / IBBI', 'https://ibbi.gov.in/', 'E', 'manual_only', 'Manual or licensed provider.', UTC_TIMESTAMP()),
('consumer_commission', 'Consumer commissions (e-Daakhil / CONFONET)', NULL, 'E', 'manual_only', 'Manual or licensed provider.', UTC_TIMESTAMP()),
('maharera_complaints', 'MahaRERA complaints / orders / appeals', NULL, 'E', 'manual_only', 'Exact match by RERA number (confidence 1.0) when captured.', UTC_TIMESTAMP()),
('listing_portals', '99acres / Housing / MagicBricks / NoBroker / SquareYards', NULL, 'F', 'policy_excluded', 'Terms prohibit automated extraction; only a licensed feed (CSV/API) may be imported. Portal images are third_party_reference_only.', UTC_TIMESTAMP()),
('developer_site', 'Official developer websites (robots.txt honoured)', NULL, 'G', 'automated', 'Approved sites only (/admin/enrichment).', UTC_TIMESTAMP()),
('osm', 'OpenStreetMap (Overpass / Nominatim)', 'https://www.openstreetmap.org/', 'H', 'automated', 'ODbL; Overpass mirrors are flaky.', UTC_TIMESTAMP()),
('wikidata', 'Wikidata', 'https://www.wikidata.org/', 'H', 'automated', 'CC0; stations and airports.', UTC_TIMESTAMP()),
('igr', 'IGR Maharashtra (Index II, ready reckoner)', 'https://igrmaharashtra.gov.in/', 'H', 'blocked_captcha', 'Index II search is CAPTCHA-gated; ready reckoner rates may be entered manually from the official publication.', UTC_TIMESTAMP());

-- ---------------------------------------------------------------------------
-- Project-level regulatory detail (spec.project fields not in the AskRera CSV).
-- ---------------------------------------------------------------------------
CREATE TABLE rera_project_details (
  rera_id                   VARCHAR(20) PRIMARY KEY,
  planning_authority        VARCHAR(200) NULL,
  land_area_sqm             DECIMAL(12,2) NULL,
  approved_layout_area_sqm  DECIMAL(12,2) NULL,
  permissible_builtup_sqm   DECIMAL(12,2) NULL,
  sanctioned_builtup_sqm    DECIMAL(12,2) NULL,
  rg_open_space_sqm         DECIMAL(12,2) NULL,
  address_line              VARCHAR(600) NULL,
  village                   VARCHAR(160) NULL,
  cts_survey_no             VARCHAR(200) NULL,
  boundary_east             VARCHAR(300) NULL,
  boundary_west             VARCHAR(300) NULL,
  boundary_north            VARCHAR(300) NULL,
  boundary_south            VARCHAR(300) NULL,
  latitude                  DECIMAL(9,7) NULL,
  longitude                 DECIMAL(10,7) NULL,
  extension_count           SMALLINT NULL,
  litigation_declared       TINYINT(1) NULL,
  investor_other_than_promoter TINYINT(1) NULL,
  bank_name                 VARCHAR(200) NULL,
  bank_ifsc                 VARCHAR(20) NULL,
  has_financial_encumbrance TINYINT(1) NULL,
  last_rera_update          DATETIME NULL,
  updated_at                DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT chk_rpd_coords CHECK ((latitude IS NULL AND longitude IS NULL) OR (latitude BETWEEN 15.5 AND 22.1 AND longitude BETWEEN 72.5 AND 80.95)),
  CONSTRAINT fk_rpd_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE rera_buildings (
  id                     BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id                VARCHAR(20) NOT NULL,
  building_name          VARCHAR(200) NOT NULL,
  wing                   VARCHAR(60) NULL,
  sanctioned_floors      SMALLINT NULL,
  habitable_floors       SMALLINT NULL,
  residential_units      INT NULL,
  non_residential_units  INT NULL,
  total_units            INT NULL,
  cc_issued_upto         VARCHAR(120) NULL,
  oc_status              VARCHAR(120) NULL,
  UNIQUE KEY uq_rb (rera_id, building_name, wing),
  CONSTRAINT fk_rb_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE rera_unit_types (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id           VARCHAR(20) NOT NULL,
  building_name     VARCHAR(200) NULL,
  apartment_type    VARCHAR(80) NOT NULL,
  carpet_area_sqm   DECIMAL(9,2) NULL,
  carpet_area_sqft  DECIMAL(10,2) AS (ROUND(carpet_area_sqm * 10.7639, 2)) STORED,
  total_units       INT NULL,
  booked_units      INT NULL,
  available_units   INT AS (IF(total_units IS NULL OR booked_units IS NULL, NULL, total_units - booked_units)) STORED,
  KEY ix_rut_rera (rera_id),
  CONSTRAINT chk_rut_booked CHECK (booked_units IS NULL OR total_units IS NULL OR booked_units <= total_units),
  CONSTRAINT fk_rut_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE rera_parking (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id       VARCHAR(20) NOT NULL,
  building_name VARCHAR(200) NULL,
  parking_type  VARCHAR(120) NOT NULL,
  two_wheeler   INT NULL,
  four_wheeler  INT NULL,
  total         INT NULL,
  allotted      INT NULL,
  KEY ix_rp_rera (rera_id),
  CONSTRAINT fk_rp_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE rera_professionals (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id         VARCHAR(20) NOT NULL,
  role            ENUM('architect','engineer','chartered_accountant','contractor','other') NOT NULL,
  name            VARCHAR(300) NOT NULL,
  registration_no VARCHAR(120) NULL,
  KEY ix_rpr_rera (rera_id),
  CONSTRAINT fk_rpr_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE rera_agents (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id        VARCHAR(20) NOT NULL,
  agent_name     VARCHAR(300) NOT NULL,
  agent_rera_no  VARCHAR(40) NULL,
  KEY ix_ra_rera (rera_id),
  CONSTRAINT fk_ra_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Promoters (developers) — corporate registry fields; builder groups.
-- ---------------------------------------------------------------------------
ALTER TABLE developers
  ADD COLUMN promoter_type ENUM('company','llp','partnership','proprietorship','individual','government','trust','society','other') NULL AFTER slug,
  ADD COLUMN cin_or_llpin VARCHAR(25) NULL AFTER promoter_type,
  ADD COLUMN pan_masked VARCHAR(12) NULL AFTER cin_or_llpin,
  ADD COLUMN incorporation_date DATE NULL,
  ADD COLUMN roc VARCHAR(80) NULL,
  ADD COLUMN authorised_capital BIGINT NULL,
  ADD COLUMN paid_up_capital BIGINT NULL,
  ADD COLUMN company_status VARCHAR(80) NULL,
  ADD COLUMN last_agm_date DATE NULL,
  ADD COLUMN registered_address VARCHAR(600) NULL,
  ADD COLUMN website VARCHAR(500) NULL,
  ADD COLUMN logo_asset_id BIGINT UNSIGNED NULL,
  ADD COLUMN risk_flags VARCHAR(300) NULL,
  ADD COLUMN registry_status ENUM('pending','done','not_found','not_applicable','blocked') NOT NULL DEFAULT 'pending',
  ADD UNIQUE KEY uq_dev_cin (cin_or_llpin);

ALTER TABLE developer_groups
  ADD COLUMN linking_evidence_json LONGTEXT NULL CHECK (linking_evidence_json IS NULL OR JSON_VALID(linking_evidence_json));

CREATE TABLE promoter_projects (
  developer_id  BIGINT UNSIGNED NOT NULL,
  rera_id       VARCHAR(20) NOT NULL,
  role          ENUM('promoter','landowner','co_promoter') NOT NULL DEFAULT 'promoter',
  PRIMARY KEY (developer_id, rera_id, role),
  KEY ix_pp_rera (rera_id),
  CONSTRAINT fk_pp_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE,
  CONSTRAINT fk_pp_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Directors: publicly published regulatory data only (name, DIN, designation). No personal contact data.
CREATE TABLE directors (
  din   CHAR(8) PRIMARY KEY,
  name  VARCHAR(200) NOT NULL,
  CONSTRAINT chk_din CHECK (din REGEXP '^[0-9]{8}$')
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE promoter_directors (
  developer_id  BIGINT UNSIGNED NOT NULL,
  din           CHAR(8) NOT NULL,
  designation   VARCHAR(120) NULL,
  appointed_on  DATE NULL,
  ceased_on     DATE NULL,
  PRIMARY KEY (developer_id, din),
  KEY ix_pd_din (din),
  CONSTRAINT fk_pd_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE,
  CONSTRAINT fk_pd_din FOREIGN KEY (din) REFERENCES directors(din) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE promoter_charges (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  developer_id  BIGINT UNSIGNED NOT NULL,
  charge_id     VARCHAR(60) NULL,
  lender        VARCHAR(300) NULL,
  amount        BIGINT NULL,
  created_on    DATE NULL,
  status        ENUM('open','satisfied','unknown') NOT NULL DEFAULT 'unknown',
  KEY ix_pc_dev (developer_id),
  CONSTRAINT fk_pch_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Litigation (matches below 0.7 stay in review; never public on a person's name alone).
-- ---------------------------------------------------------------------------
CREATE TABLE litigation (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id           VARCHAR(20) NULL,
  developer_id      BIGINT UNSIGNED NULL,
  forum             ENUM('maharera_complaint','maharera_appeal','ecourts_district','high_court','nclt','ibbi','consumer_commission') NOT NULL,
  case_no           VARCHAR(120) NOT NULL,
  filing_date       DATE NULL,
  parties           VARCHAR(1000) NULL,
  status            VARCHAR(120) NULL,
  next_date         DATE NULL,
  match_method      ENUM('rera_no','cin_or_name_address','legal_name','fuzzy_name','manual') NOT NULL,
  match_confidence  DECIMAL(3,2) NOT NULL,
  source_url        VARCHAR(1000) NULL,
  review_status     ENUM('pending','accepted','rejected') NOT NULL DEFAULT 'pending',
  reviewed_by       BIGINT UNSIGNED NULL,
  reviewed_at       DATETIME NULL,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_lit_case (forum, case_no, rera_id, developer_id),
  KEY ix_lit_rera (rera_id),
  KEY ix_lit_dev (developer_id),
  CONSTRAINT chk_lit_target CHECK (rera_id IS NOT NULL OR developer_id IS NOT NULL),
  CONSTRAINT fk_lit_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_lit_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE,
  CONSTRAINT fk_lit_rev FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Documents, QPR.
-- ---------------------------------------------------------------------------
CREATE TABLE rera_documents (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id         VARCHAR(20) NOT NULL,
  doc_category    ENUM('qpr','form1','form2','form3','cc','oc','title_report','encumbrance','sanctioned_plan','layout_plan','registration_certificate','other') NOT NULL,
  doc_name        VARCHAR(300) NOT NULL,
  uploaded_on     DATE NULL,
  source_url      VARCHAR(1000) NULL,
  stored_path     VARCHAR(500) NULL,
  sha256          CHAR(64) NULL,
  bytes           BIGINT NULL,
  text_extracted  MEDIUMTEXT NULL,
  text_method     ENUM('pdf_text','pdf_ocr','none') NULL,
  fetch_status    ENUM('indexed','stored','parsed','failed') NOT NULL DEFAULT 'indexed',
  added_by        BIGINT UNSIGNED NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rd_sha (rera_id, sha256),
  KEY ix_rd_rera (rera_id, doc_category),
  CONSTRAINT fk_rd_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_rd_user FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE qpr (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id           VARCHAR(20) NOT NULL,
  quarter           CHAR(7) NOT NULL,                 -- e.g. 2026-Q2
  construction_pct  DECIMAL(5,2) NULL,
  units_booked      INT NULL,
  funds_utilised    BIGINT NULL,
  source_doc_id     BIGINT UNSIGNED NULL,
  UNIQUE KEY uq_qpr (rera_id, quarter),
  CONSTRAINT chk_qpr_pct CHECK (construction_pct IS NULL OR construction_pct BETWEEN 0 AND 100),
  CONSTRAINT fk_qpr_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_qpr_doc FOREIGN KEY (source_doc_id) REFERENCES rera_documents(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Market listings (licensed feed or manual only), location context, valuation.
-- ---------------------------------------------------------------------------
CREATE TABLE market_listings (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id              VARCHAR(20) NOT NULL,
  portal               VARCHAR(80) NOT NULL,
  listing_url          VARCHAR(1000) NULL,
  config_label         VARCHAR(60) NULL,
  carpet_sqft_claimed  DECIMAL(10,2) NULL,
  price_min            BIGINT NULL,
  price_max            BIGINT NULL,
  price_per_sqft       INT NULL,
  possession_claimed   VARCHAR(60) NULL,
  amenities_json       LONGTEXT NULL CHECK (amenities_json IS NULL OR JSON_VALID(amenities_json)),
  source_kind          ENUM('licensed_feed','manual') NOT NULL,
  rera_verified_on_page TINYINT(1) NOT NULL DEFAULT 0,
  fetched_at           DATETIME NOT NULL,
  KEY ix_ml_rera (rera_id),
  CONSTRAINT fk_ml_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE location_context (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id     VARCHAR(20) NOT NULL,
  poi_type    ENUM('rail_station','metro_station','airport','school','hospital','highway','mall','other') NOT NULL,
  poi_name    VARCHAR(300) NULL,
  distance_m  INT NOT NULL,
  source      VARCHAR(40) NOT NULL,
  source_ref  VARCHAR(1000) NULL,
  computed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_lcx_rera (rera_id, poi_type),
  CONSTRAINT fk_lcx_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ready_reckoner_rates (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  year          SMALLINT NOT NULL,
  district      VARCHAR(120) NOT NULL,
  taluka        VARCHAR(120) NULL,
  village       VARCHAR(160) NULL,
  zone          VARCHAR(120) NULL,
  rate_per_sqm  INT NOT NULL,
  source_ref    VARCHAR(1000) NULL,
  KEY ix_rr (district, village, year)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE igr_transactions (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id              VARCHAR(20) NOT NULL,
  doc_no               VARCHAR(80) NOT NULL,
  reg_date             DATE NULL,
  consideration_value  BIGINT NULL,
  area_sqm             DECIMAL(10,2) NULL,
  unit_ref             VARCHAR(120) NULL,
  source_ref           VARCHAR(1000) NULL,
  UNIQUE KEY uq_igr (rera_id, doc_no),
  CONSTRAINT fk_igr_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Assets (spec.asset) → media_assets. New rights statuses are NOT public unless an editor approves display.
-- ---------------------------------------------------------------------------
ALTER TABLE media_assets DROP COLUMN is_public;
ALTER TABLE media_assets
  MODIFY COLUMN rights ENUM('owned','licensed','developer_permission','public_domain','cc_licence','platform_embed','link_only','unknown',
                            'official_regulatory','official_builder','third_party_reference_only') NOT NULL DEFAULT 'unknown',
  MODIFY COLUMN kind ENUM('image','brochure_pdf','floor_plan','video','video_embed','logo') NOT NULL,
  ADD COLUMN asset_type ENUM('logo','elevation','amenity','floor_plan','layout_plan','brochure','site_photo','location_map','other') NULL AFTER kind,
  ADD COLUMN developer_id BIGINT UNSIGNED NULL AFTER asset_type,
  ADD COLUMN source_name VARCHAR(200) NULL,
  ADD COLUMN phash CHAR(16) NULL,
  ADD COLUMN is_primary TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN display_approved TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN fetched_at DATETIME NULL,
  ADD KEY ix_ma_phash (phash),
  ADD KEY ix_ma_dev (developer_id),
  ADD CONSTRAINT fk_ma_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE SET NULL;
ALTER TABLE media_assets
  ADD COLUMN is_public TINYINT(1) AS (
    rights IN ('owned','licensed','developer_permission','public_domain','cc_licence','platform_embed')
    OR (rights IN ('official_regulatory','official_builder') AND display_approved = 1)
  ) STORED;

-- ---------------------------------------------------------------------------
-- Conflicts (MahaRERA wins), history, jobs, raw evidence, quality.
-- ---------------------------------------------------------------------------
CREATE TABLE conflict_log (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entity       VARCHAR(40) NOT NULL,
  entity_id    VARCHAR(64) NOT NULL,
  field        VARCHAR(64) NOT NULL,
  value_a      VARCHAR(1000) NULL,
  source_a     VARCHAR(200) NOT NULL,
  value_b      VARCHAR(1000) NULL,
  source_b     VARCHAR(200) NOT NULL,
  resolution   ENUM('maharera_wins','manual','accepted_b','dismissed') NULL,
  resolved_by  BIGINT UNSIGNED NULL,
  resolved_at  DATETIME NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_cl_entity (entity, entity_id),
  KEY ix_cl_open (resolution),
  CONSTRAINT fk_cl_user FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE record_history (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entity      VARCHAR(40) NOT NULL,
  entity_id   VARCHAR(64) NOT NULL,
  field       VARCHAR(64) NOT NULL,
  old_value   VARCHAR(2000) NULL,
  new_value   VARCHAR(2000) NULL,
  source      VARCHAR(200) NULL,
  changed_by  BIGINT UNSIGNED NULL,
  changed_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_rh_entity (entity, entity_id, field)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE pipeline_batches (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  phase        TINYINT NOT NULL,
  batch_no     INT NOT NULL,
  size         INT NOT NULL,
  status       ENUM('planned','running','done','stopped') NOT NULL DEFAULT 'planned',
  stats_json   LONGTEXT NULL CHECK (stats_json IS NULL OR JSON_VALID(stats_json)),
  started_at   DATETIME NULL,
  finished_at  DATETIME NULL,
  UNIQUE KEY uq_pb (phase, batch_no)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE pipeline_jobs (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  phase         TINYINT NOT NULL,
  agent         VARCHAR(4) NOT NULL,
  entity_type   ENUM('rera','promoter','group') NOT NULL,
  entity_id     VARCHAR(64) NOT NULL,
  source        VARCHAR(64) NOT NULL,
  batch_id      BIGINT UNSIGNED NULL,
  status        ENUM('queued','running','done','partial','not_found','failed','blocked_captcha','blocked_auth','skipped_policy','manual_queue') NOT NULL DEFAULT 'queued',
  attempts      TINYINT NOT NULL DEFAULT 0,
  error_code    VARCHAR(80) NULL,
  result_json   LONGTEXT NULL CHECK (result_json IS NULL OR JSON_VALID(result_json)),
  run_after     DATETIME NULL,
  started_at    DATETIME NULL,
  finished_at   DATETIME NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_pj_task (phase, entity_id, source),
  KEY ix_pj_queue (status, phase, run_after),
  KEY ix_pj_batch (batch_id),
  CONSTRAINT fk_pj_batch FOREIGN KEY (batch_id) REFERENCES pipeline_batches(id) ON DELETE SET NULL,
  CONSTRAINT fk_pj_source FOREIGN KEY (source) REFERENCES source_registry(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE raw_evidence (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  source       VARCHAR(64) NOT NULL,
  entity_id    VARCHAR(64) NOT NULL,
  fetched_at   DATETIME NOT NULL,
  path         VARCHAR(500) NOT NULL,          -- raw/{source}/{entity}/{fetched_at}.{ext}
  sha256       CHAR(64) NOT NULL,
  mime         VARCHAR(100) NULL,
  bytes        BIGINT NULL,
  job_id       BIGINT UNSIGNED NULL,
  KEY ix_re_entity (entity_id, source),
  CONSTRAINT fk_re_job FOREIGN KEY (job_id) REFERENCES pipeline_jobs(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE project_quality (
  rera_id             VARCHAR(20) PRIMARY KEY,
  completeness_score  TINYINT UNSIGNED NOT NULL,          -- 0–100 (spec weights)
  components_json     LONGTEXT NOT NULL CHECK (JSON_VALID(components_json)),
  issues_json         LONGTEXT NULL CHECK (issues_json IS NULL OR JSON_VALID(issues_json)),
  computed_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_pq_score (completeness_score),
  CONSTRAINT fk_pq_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
