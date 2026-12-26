-- 001_core_schema.sql
-- MMR Real Estate Intelligence Platform — core schema
-- Target: MariaDB 10.4+ / MySQL 8.0+ (InnoDB, utf8mb4)
-- Spatial values are stored as lon/lat (x = longitude, y = latitude), SRID 4326.
-- Access control is enforced in the application layer (no RLS in MySQL); the web
-- DB user is granted DML only (see DEPLOYMENT_GUIDE.md).

SET NAMES utf8mb4;

-- ---------------------------------------------------------------------------
-- Users & sessions (custom email-OTP auth)
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email            VARCHAR(254) NOT NULL,
  full_name        VARCHAR(200) NULL,
  phone            VARCHAR(20)  NULL,
  role             ENUM('user','agent','editor','admin') NOT NULL DEFAULT 'user',
  marketing_consent TINYINT(1) NOT NULL DEFAULT 0,
  consent_at       DATETIME NULL,
  is_active        TINYINT(1) NOT NULL DEFAULT 1,
  last_login_at    DATETIME NULL,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE auth_otps (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email        VARCHAR(254) NOT NULL,
  code_hash    CHAR(64) NOT NULL,            -- sha256(code + secret)
  attempts     TINYINT UNSIGNED NOT NULL DEFAULT 0,
  expires_at   DATETIME NOT NULL,
  consumed_at  DATETIME NULL,
  ip_hash      CHAR(64) NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_otps_email (email, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE sessions (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id      BIGINT UNSIGNED NOT NULL,
  token_hash   CHAR(64) NOT NULL,            -- sha256 of the cookie token; raw token never stored
  expires_at   DATETIME NOT NULL,
  user_agent   VARCHAR(300) NULL,
  ip_hash      CHAR(64) NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sessions_token (token_hash),
  KEY ix_sessions_user (user_id),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Provenance
-- ---------------------------------------------------------------------------
CREATE TABLE sources (
  id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code               VARCHAR(64) NOT NULL,
  name               VARCHAR(200) NOT NULL,
  kind               ENUM('registry','registry_derived','developer_site','admin_entry','import_file','geocoder','osm','government','other') NOT NULL,
  url                VARCHAR(1000) NULL,
  licence            VARCHAR(200) NULL,
  attribution        VARCHAR(500) NULL,
  robots_checked_at  DATETIME NULL,
  default_confidence ENUM('verified','indicative','estimated','unavailable') NOT NULL,
  notes              TEXT NULL,
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sources_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE field_provenance (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entity_type    VARCHAR(40) NOT NULL,        -- project | rera_registration | developer | ...
  entity_id      VARCHAR(64) NOT NULL,        -- numeric id or rera_id
  field_name     VARCHAR(64) NOT NULL,
  value_json     LONGTEXT NULL CHECK (value_json IS NULL OR JSON_VALID(value_json)),
  source_id      BIGINT UNSIGNED NOT NULL,
  source_ref     VARCHAR(1000) NULL,          -- page URL / file+row
  retrieved_at   DATETIME NOT NULL,
  verified_at    DATETIME NULL,
  verified_by    BIGINT UNSIGNED NULL,
  confidence     ENUM('verified','indicative','estimated','unavailable') NOT NULL,
  is_current     TINYINT(1) NOT NULL DEFAULT 1,
  superseded_by  BIGINT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_prov_entity (entity_type, entity_id, field_name, is_current),
  CONSTRAINT fk_prov_source FOREIGN KEY (source_id) REFERENCES sources(id),
  CONSTRAINT fk_prov_verifier FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Geography (self-referencing, admin-extendable)
-- ---------------------------------------------------------------------------
CREATE TABLE geo_areas (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  parent_id     BIGINT UNSIGNED NULL,
  level         ENUM('region','district','taluka','ward','market_zone','locality','micro_market') NOT NULL,
  name          VARCHAR(160) NOT NULL,
  slug          VARCHAR(160) NOT NULL,
  aliases_json  LONGTEXT NULL CHECK (aliases_json IS NULL OR JSON_VALID(aliases_json)),
  label_lat     DECIMAL(9,6) NULL,            -- label placement only, never a project pin
  label_lng     DECIMAL(9,6) NULL,
  is_published  TINYINT(1) NOT NULL DEFAULT 0,
  sort_order    INT NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_geo_parent_slug (parent_id, slug),
  KEY ix_geo_level (level),
  CONSTRAINT fk_geo_parent FOREIGN KEY (parent_id) REFERENCES geo_areas(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Boundaries live in their own table: InnoDB spatial indexes require NOT NULL geometry.
CREATE TABLE geo_boundaries (
  area_id     BIGINT UNSIGNED PRIMARY KEY,
  boundary    GEOMETRY NOT NULL,              -- (MULTI)POLYGON, lon/lat
  source_id   BIGINT UNSIGNED NULL,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  SPATIAL KEY sx_geo_boundary (boundary),
  CONSTRAINT fk_gb_area FOREIGN KEY (area_id) REFERENCES geo_areas(id) ON DELETE CASCADE,
  CONSTRAINT fk_gb_source FOREIGN KEY (source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Market zones (e.g. Navi Mumbai) spanning several areas
CREATE TABLE geo_area_links (
  zone_id    BIGINT UNSIGNED NOT NULL,
  member_id  BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (zone_id, member_id),
  CONSTRAINT fk_gal_zone FOREIGN KEY (zone_id) REFERENCES geo_areas(id) ON DELETE CASCADE,
  CONSTRAINT fk_gal_member FOREIGN KEY (member_id) REFERENCES geo_areas(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE pincodes (
  pincode              CHAR(6) PRIMARY KEY,
  district_id          BIGINT UNSIGNED NULL,
  default_locality_id  BIGINT UNSIGNED NULL,
  market_zone_id       BIGINT UNSIGNED NULL,
  source_id            BIGINT UNSIGNED NULL,
  CONSTRAINT fk_pin_district FOREIGN KEY (district_id) REFERENCES geo_areas(id),
  CONSTRAINT fk_pin_locality FOREIGN KEY (default_locality_id) REFERENCES geo_areas(id),
  CONSTRAINT fk_pin_zone FOREIGN KEY (market_zone_id) REFERENCES geo_areas(id),
  CONSTRAINT fk_pin_source FOREIGN KEY (source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Raw registry strings -> canonical area (e.g. 'Raigarh' -> Raigad, 'Ward GNorth' -> G/North)
CREATE TABLE geo_raw_mappings (
  raw_district  VARCHAR(120) NOT NULL,
  raw_taluka    VARCHAR(120) NOT NULL DEFAULT '',
  area_id       BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (raw_district, raw_taluka),
  CONSTRAINT fk_grm_area FOREIGN KEY (area_id) REFERENCES geo_areas(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Developers
-- ---------------------------------------------------------------------------
CREATE TABLE developer_groups (
  id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name               VARCHAR(200) NOT NULL,
  slug               VARCHAR(200) NOT NULL,
  website            VARCHAR(500) NULL,
  logo_media_id      BIGINT UNSIGNED NULL,
  description        TEXT NULL,
  confidence         ENUM('verified','indicative','estimated','unavailable') NOT NULL DEFAULT 'indicative',
  primary_source_id  BIGINT UNSIGNED NULL,
  created_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at         DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dg_slug (slug),
  CONSTRAINT fk_dg_source FOREIGN KEY (primary_source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE developers (
  id                      BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  group_id                BIGINT UNSIGNED NULL,
  legal_name              VARCHAR(300) NOT NULL,
  normalized_name         VARCHAR(300) NOT NULL,
  slug                    VARCHAR(300) NOT NULL,
  group_match_method      ENUM('manual','rule') NULL,
  group_match_confidence  DECIMAL(3,2) NULL,
  confidence              ENUM('verified','indicative','estimated','unavailable') NOT NULL DEFAULT 'verified',
  primary_source_id       BIGINT UNSIGNED NULL,
  created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_dev_normalized (normalized_name),
  UNIQUE KEY uq_dev_slug (slug),
  KEY ix_dev_group (group_id),
  CONSTRAINT fk_dev_group FOREIGN KEY (group_id) REFERENCES developer_groups(id) ON DELETE SET NULL,
  CONSTRAINT fk_dev_source FOREIGN KEY (primary_source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Projects & RERA registrations
-- ---------------------------------------------------------------------------
CREATE TABLE projects (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  slug                 VARCHAR(220) NOT NULL,
  name                 VARCHAR(300) NOT NULL,
  developer_group_id   BIGINT UNSIGNED NULL,
  developer_id         BIGINT UNSIGNED NULL,
  project_type         ENUM('residential','commercial','mixed','plotted','others') NULL,
  district_id          BIGINT UNSIGNED NULL,
  taluka_id            BIGINT UNSIGNED NULL,
  locality_id          BIGINT UNSIGNED NULL,
  address              VARCHAR(600) NULL,
  pincode              CHAR(6) NULL,
  location_status      ENUM('verified','geocoded','pending') NOT NULL DEFAULT 'pending',
  lat                  DECIMAL(9,6) NULL,     -- NULL unless location_status <> 'pending'
  lng                  DECIMAL(9,6) NULL,
  location_accuracy_m  INT NULL,
  location_source_id   BIGINT UNSIGNED NULL,
  derived_status       ENUM('ongoing','ongoing_extended','completed','lapsed','deregistered','abeyance','unknown') NOT NULL DEFAULT 'unknown',
  earliest_completion  DATE NULL,
  latest_completion    DATE NULL,
  total_units          INT NULL,
  price_min_inr        BIGINT NULL,
  price_max_inr        BIGINT NULL,
  price_confidence     ENUM('verified','indicative','estimated','unavailable') NOT NULL DEFAULT 'unavailable',
  description          TEXT NULL,             -- original text only
  search_text          TEXT NULL,             -- name + developer + locality + aliases
  is_published         TINYINT(1) NOT NULL DEFAULT 0,
  confidence           ENUM('verified','indicative','estimated','unavailable') NOT NULL DEFAULT 'verified',
  primary_source_id    BIGINT UNSIGNED NULL,
  last_verified_at     DATETIME NULL,
  verified_by          BIGINT UNSIGNED NULL,
  created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_projects_slug (slug),
  KEY ix_projects_pub_status (is_published, derived_status, district_id),
  KEY ix_projects_latlng (lat, lng),
  KEY ix_projects_locality (locality_id),
  FULLTEXT KEY ft_projects_search (name, search_text),
  CONSTRAINT chk_projects_location CHECK (
    (location_status = 'pending' AND lat IS NULL AND lng IS NULL) OR
    (location_status <> 'pending' AND lat BETWEEN 18.0 AND 20.5 AND lng BETWEEN 72.0 AND 74.0)
  ),
  CONSTRAINT fk_projects_dg FOREIGN KEY (developer_group_id) REFERENCES developer_groups(id) ON DELETE SET NULL,
  CONSTRAINT fk_projects_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE SET NULL,
  CONSTRAINT fk_projects_district FOREIGN KEY (district_id) REFERENCES geo_areas(id),
  CONSTRAINT fk_projects_taluka FOREIGN KEY (taluka_id) REFERENCES geo_areas(id),
  CONSTRAINT fk_projects_locality FOREIGN KEY (locality_id) REFERENCES geo_areas(id),
  CONSTRAINT fk_projects_locsrc FOREIGN KEY (location_source_id) REFERENCES sources(id),
  CONSTRAINT fk_projects_src FOREIGN KEY (primary_source_id) REFERENCES sources(id),
  CONSTRAINT fk_projects_verifier FOREIGN KEY (verified_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Spatial twin of projects.lat/lng, maintained by the application on location change.
CREATE TABLE project_locations (
  project_id  BIGINT UNSIGNED PRIMARY KEY,
  geom        POINT NOT NULL,                 -- POINT(lng lat)
  SPATIAL KEY sx_project_geom (geom),
  CONSTRAINT fk_pl_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE rera_registrations (
  rera_id              VARCHAR(20) PRIMARY KEY,   -- P########### or P[RMCP]#############
  project_id           BIGINT UNSIGNED NULL,
  registered_name      VARCHAR(400) NOT NULL,
  developer_id         BIGINT UNSIGNED NULL,
  promoter_name_raw    VARCHAR(400) NULL,
  project_type_raw     VARCHAR(80) NULL,
  project_type         ENUM('residential','commercial','mixed','plotted','others') NULL,
  status               ENUM('ongoing','ongoing_extended','completed','lapsed','deregistered','abeyance','unknown') NOT NULL,
  raw_district         VARCHAR(120) NULL,
  raw_taluka           VARCHAR(120) NULL,
  pincode              CHAR(6) NULL,
  district_id          BIGINT UNSIGNED NULL,
  taluka_id            BIGINT UNSIGNED NULL,
  registration_date    DATE NULL,
  original_completion  DATE NULL,
  proposed_completion  DATE NULL,
  total_units          INT NULL,                  -- NULL = unavailable
  source_id            BIGINT UNSIGNED NOT NULL,
  snapshot_as_of       DATE NOT NULL,
  grouping_method      ENUM('manual','rule','single') NULL,
  grouping_confidence  DECIMAL(3,2) NULL,
  qa_flags             VARCHAR(500) NULL,         -- comma-separated flags
  created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_rera_project (project_id),
  KEY ix_rera_dev (developer_id),
  KEY ix_rera_geo (district_id, taluka_id, status),
  KEY ix_rera_pincode (pincode),
  CONSTRAINT fk_rera_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
  CONSTRAINT fk_rera_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE SET NULL,
  CONSTRAINT fk_rera_district FOREIGN KEY (district_id) REFERENCES geo_areas(id),
  CONSTRAINT fk_rera_taluka FOREIGN KEY (taluka_id) REFERENCES geo_areas(id),
  CONSTRAINT fk_rera_source FOREIGN KEY (source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE registration_status_history (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  rera_id         VARCHAR(20) NOT NULL,
  field           VARCHAR(64) NOT NULL,
  old_value       VARCHAR(400) NULL,
  new_value       VARCHAR(400) NULL,
  snapshot_as_of  DATE NOT NULL,
  import_id       BIGINT UNSIGNED NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_rsh_rera (rera_id),
  CONSTRAINT fk_rsh_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations(rera_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE project_configurations (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id       BIGINT UNSIGNED NOT NULL,
  label            VARCHAR(60) NOT NULL,          -- '2 BHK'
  bedrooms         DECIMAL(3,1) NULL,
  carpet_sqft_min  INT NULL,
  carpet_sqft_max  INT NULL,
  price_min_inr    BIGINT NULL,
  price_max_inr    BIGINT NULL,
  confidence       ENUM('verified','indicative','estimated','unavailable') NOT NULL,
  source_id        BIGINT UNSIGNED NOT NULL,
  source_ref       VARCHAR(1000) NULL,
  retrieved_at     DATETIME NOT NULL,
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_pc_project (project_id),
  CONSTRAINT fk_pc_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pc_source FOREIGN KEY (source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE amenities (
  id     BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code   VARCHAR(60) NOT NULL,
  label  VARCHAR(120) NOT NULL,
  icon   VARCHAR(60) NULL,
  UNIQUE KEY uq_amenity_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE project_amenities (
  project_id  BIGINT UNSIGNED NOT NULL,
  amenity_id  BIGINT UNSIGNED NOT NULL,
  source_id   BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (project_id, amenity_id),
  CONSTRAINT fk_pa_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pa_amenity FOREIGN KEY (amenity_id) REFERENCES amenities(id),
  CONSTRAINT fk_pa_source FOREIGN KEY (source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Infrastructure layers
-- ---------------------------------------------------------------------------
CREATE TABLE infra_layers (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code          VARCHAR(60) NOT NULL,
  label         VARCHAR(120) NOT NULL,
  style_json    LONGTEXT NULL CHECK (style_json IS NULL OR JSON_VALID(style_json)),
  source_id     BIGINT UNSIGNED NULL,
  is_published  TINYINT(1) NOT NULL DEFAULT 0,
  UNIQUE KEY uq_infra_code (code),
  CONSTRAINT fk_il_source FOREIGN KEY (source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE infra_features (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  layer_id       BIGINT UNSIGNED NOT NULL,
  name           VARCHAR(200) NULL,
  status         ENUM('operational','under_construction','proposed','unknown') NOT NULL DEFAULT 'unknown',
  expected_year  SMALLINT NULL,
  geom           GEOMETRY NOT NULL,
  confidence     ENUM('verified','indicative','estimated','unavailable') NOT NULL,
  source_id      BIGINT UNSIGNED NOT NULL,
  source_ref     VARCHAR(1000) NULL,
  retrieved_at   DATETIME NOT NULL,
  SPATIAL KEY sx_infra_geom (geom),
  KEY ix_if_layer (layer_id),
  CONSTRAINT fk_if_layer FOREIGN KEY (layer_id) REFERENCES infra_layers(id) ON DELETE CASCADE,
  CONSTRAINT fk_if_source FOREIGN KEY (source_id) REFERENCES sources(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE project_infra_distances (
  project_id  BIGINT UNSIGNED NOT NULL,
  feature_id  BIGINT UNSIGNED NOT NULL,
  distance_m  INT NOT NULL,
  method      ENUM('straight_line','route') NOT NULL DEFAULT 'straight_line',
  PRIMARY KEY (project_id, feature_id),
  CONSTRAINT fk_pid_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pid_feature FOREIGN KEY (feature_id) REFERENCES infra_features(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Media (rights-tracked). Media with rights='unknown' or 'link_only' is never served publicly.
-- ---------------------------------------------------------------------------
CREATE TABLE media_assets (
  id                       BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind                     ENUM('image','brochure_pdf','floor_plan','video','video_embed') NOT NULL,
  storage_key              VARCHAR(500) NULL,     -- S3/R2 key for stored files
  external_url             VARCHAR(1000) NULL,    -- e.g. official YouTube embed or source page
  mime                     VARCHAR(100) NULL,
  width                    INT NULL,
  height                   INT NULL,
  bytes                    BIGINT NULL,
  sha256                   CHAR(64) NULL,
  rights                   ENUM('owned','licensed','developer_permission','public_domain','cc_licence','platform_embed','link_only','unknown') NOT NULL DEFAULT 'unknown',
  rights_holder            VARCHAR(300) NULL,
  licence                  VARCHAR(200) NULL,
  permission_evidence_url  VARCHAR(1000) NULL,
  attribution              VARCHAR(500) NULL,
  is_public                TINYINT(1) AS (rights NOT IN ('unknown','link_only')) STORED,
  uploaded_by              BIGINT UNSIGNED NULL,
  created_at               DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_media_sha (sha256),
  CONSTRAINT fk_media_uploader FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE project_media (
  project_id  BIGINT UNSIGNED NOT NULL,
  media_id    BIGINT UNSIGNED NOT NULL,
  role        VARCHAR(40) NOT NULL DEFAULT 'gallery',
  sort        INT NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, media_id),
  CONSTRAINT fk_pm_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pm_media FOREIGN KEY (media_id) REFERENCES media_assets(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- CRM & engagement
-- ---------------------------------------------------------------------------
CREATE TABLE enquiries (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id      BIGINT UNSIGNED NULL,
  user_id         BIGINT UNSIGNED NULL,
  name            VARCHAR(200) NOT NULL,
  phone           VARCHAR(20) NULL,
  email           VARCHAR(254) NULL,
  enquiry_type    ENUM('brochure','price','site_visit','callback','general') NOT NULL DEFAULT 'general',
  budget_band     VARCHAR(40) NULL,
  preferred_time  VARCHAR(80) NULL,
  message         TEXT NULL,
  consent         TINYINT(1) NOT NULL,
  utm_json        LONGTEXT NULL CHECK (utm_json IS NULL OR JSON_VALID(utm_json)),
  referrer        VARCHAR(1000) NULL,
  page_url        VARCHAR(1000) NULL,
  status          ENUM('new','contacted','qualified','visit','won','lost','spam') NOT NULL DEFAULT 'new',
  assigned_to     BIGINT UNSIGNED NULL,
  notified_at     DATETIME NULL,
  ip_hash         CHAR(64) NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_enq_status (status, created_at),
  CONSTRAINT chk_enq_consent CHECK (consent = 1),
  CONSTRAINT chk_enq_contact CHECK (phone IS NOT NULL OR email IS NOT NULL),
  CONSTRAINT fk_enq_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
  CONSTRAINT fk_enq_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_enq_assignee FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE enquiry_events (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id    BIGINT UNSIGNED NOT NULL,
  actor_id      BIGINT UNSIGNED NULL,
  kind          VARCHAR(40) NOT NULL,
  payload_json  LONGTEXT NULL CHECK (payload_json IS NULL OR JSON_VALID(payload_json)),
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_ee_enquiry (enquiry_id),
  CONSTRAINT fk_ee_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries(id) ON DELETE CASCADE,
  CONSTRAINT fk_ee_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE saved_projects (
  user_id     BIGINT UNSIGNED NOT NULL,
  project_id  BIGINT UNSIGNED NOT NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, project_id),
  CONSTRAINT fk_sp_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_sp_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE saved_searches (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id       BIGINT UNSIGNED NOT NULL,
  name          VARCHAR(120) NOT NULL,
  filters_json  LONGTEXT NOT NULL CHECK (JSON_VALID(filters_json)),
  notify        TINYINT(1) NOT NULL DEFAULT 0,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_ss_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Import, enrichment & QA
-- ---------------------------------------------------------------------------
CREATE TABLE imports (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  source_id            BIGINT UNSIGNED NOT NULL,
  file_name            VARCHAR(300) NOT NULL,
  file_sha256          CHAR(64) NOT NULL,
  kind                 VARCHAR(40) NOT NULL,          -- maharera_csv | xlsx_generic
  column_mapping_json  LONGTEXT NULL CHECK (column_mapping_json IS NULL OR JSON_VALID(column_mapping_json)),
  status               ENUM('uploaded','dry_run','published','failed') NOT NULL DEFAULT 'uploaded',
  stats_json           LONGTEXT NULL CHECK (stats_json IS NULL OR JSON_VALID(stats_json)),
  created_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_imp_source FOREIGN KEY (source_id) REFERENCES sources(id),
  CONSTRAINT fk_imp_user FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE raw_import_rows (
  import_id  BIGINT UNSIGNED NOT NULL,
  row_num    INT NOT NULL,
  data_json  LONGTEXT NOT NULL CHECK (JSON_VALID(data_json)),
  PRIMARY KEY (import_id, row_num),
  CONSTRAINT fk_rir_import FOREIGN KEY (import_id) REFERENCES imports(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE data_conflicts (
  id                      BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  entity_type             VARCHAR(40) NOT NULL,
  entity_id               VARCHAR(64) NOT NULL,
  field_name              VARCHAR(64) NOT NULL,
  current_provenance_id   BIGINT UNSIGNED NULL,
  incoming_provenance_id  BIGINT UNSIGNED NOT NULL,
  status                  ENUM('open','kept_current','accepted_incoming','dismissed') NOT NULL DEFAULT 'open',
  resolved_by             BIGINT UNSIGNED NULL,
  resolved_at             DATETIME NULL,
  created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_dc_status (status),
  CONSTRAINT fk_dc_cur FOREIGN KEY (current_provenance_id) REFERENCES field_provenance(id),
  CONSTRAINT fk_dc_inc FOREIGN KEY (incoming_provenance_id) REFERENCES field_provenance(id),
  CONSTRAINT fk_dc_user FOREIGN KEY (resolved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE enrichment_jobs (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind         VARCHAR(40) NOT NULL,            -- geocode | developer_site | infra_distance | osm_match
  target_type  VARCHAR(40) NOT NULL,
  target_id    VARCHAR(64) NOT NULL,
  status       ENUM('queued','running','done','failed','skipped') NOT NULL DEFAULT 'queued',
  attempts     INT NOT NULL DEFAULT 0,
  result_json  LONGTEXT NULL CHECK (result_json IS NULL OR JSON_VALID(result_json)),
  error        TEXT NULL,
  run_after    DATETIME NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_ej_queue (status, kind, run_after)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE audit_log (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  actor_id     BIGINT UNSIGNED NULL,
  action       VARCHAR(60) NOT NULL,
  entity_type  VARCHAR(40) NULL,
  entity_id    VARCHAR(64) NULL,
  diff_json    LONGTEXT NULL CHECK (diff_json IS NULL OR JSON_VALID(diff_json)),
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_audit_entity (entity_type, entity_id),
  CONSTRAINT fk_audit_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- AI assistant
-- ---------------------------------------------------------------------------
CREATE TABLE ai_conversations (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id     BIGINT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_aic_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE ai_messages (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  conversation_id      BIGINT UNSIGNED NOT NULL,
  role                 ENUM('user','assistant') NOT NULL,
  content              MEDIUMTEXT NOT NULL,
  cited_entities_json  LONGTEXT NULL CHECK (cited_entities_json IS NULL OR JSON_VALID(cited_entities_json)),
  tokens_in            INT NULL,
  tokens_out           INT NULL,
  model                VARCHAR(60) NULL,
  created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_aim_conv (conversation_id),
  CONSTRAINT fk_aim_conv FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
