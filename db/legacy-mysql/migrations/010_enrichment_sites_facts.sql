-- 010_enrichment_sites_facts.sql
-- Phase 8 enrichment: official developer websites (added by an admin with evidence), facts extracted from
-- them awaiting editor review, and the sources used for provenance. Nothing here is public by itself:
-- a fact only reaches projects / project_configurations / location_candidates when an editor approves it.
-- See docs/ENRICHMENT.md and docs/DATA_SOURCES_POLICY.md.

SET NAMES utf8mb4;

INSERT INTO sources (code, name, kind, url, licence, attribution, default_confidence, notes) VALUES
('developer_site',
 'Official developer websites',
 'developer_site',
 NULL, NULL, NULL,
 'indicative',
 'Facts (address, BHK mix, carpet area, price) read from a developer''s own official website, only where robots.txt allows. Page URL in source_ref; text is never copied verbatim to public pages.'),
('nominatim',
 'Nominatim (OpenStreetMap geocoder)',
 'geocoder',
 'https://nominatim.openstreetmap.org/',
 'ODbL 1.0',
 '© OpenStreetMap contributors',
 'indicative',
 'Address → coordinates at ≤ 1 request/second with an on-disk cache. Candidates only; editor approval required.')
ON DUPLICATE KEY UPDATE code = code;

-- Official developer websites. One row per host. Admin-only additions, with evidence that the site is official.
CREATE TABLE developer_sites (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  group_id             BIGINT UNSIGNED NULL,              -- optional brand (developer_groups)
  url                  VARCHAR(500) NOT NULL,             -- start URL (normally the home page)
  host                 VARCHAR(255) NOT NULL,             -- lower-case host without leading www.
  label                VARCHAR(200) NOT NULL,             -- e.g. 'Oberoi Realty'
  official_evidence    VARCHAR(1000) NOT NULL,            -- why we believe this is the official site
  status               ENUM('approved','disabled') NOT NULL DEFAULT 'approved',
  added_by             BIGINT UNSIGNED NULL,
  robots_checked_at    DATETIME NULL,
  robots_allowed       TINYINT(1) NULL,                   -- NULL = never checked
  robots_crawl_delay_s INT NULL,
  robots_note          VARCHAR(500) NULL,
  last_crawled_at      DATETIME NULL,
  last_crawl_json      LONGTEXT NULL CHECK (last_crawl_json IS NULL OR JSON_VALID(last_crawl_json)),
  created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_ds_host (host),
  KEY ix_ds_status (status),
  CONSTRAINT fk_ds_group FOREIGN KEY (group_id) REFERENCES developer_groups(id) ON DELETE SET NULL,
  CONSTRAINT fk_ds_user FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Promoter legal entities (registry `developers`) that publish on a site. Used ONLY for the
-- "exact normalised project name + same developer" match; RERA-ID matches do not need it.
CREATE TABLE developer_site_entities (
  site_id       BIGINT UNSIGNED NOT NULL,
  developer_id  BIGINT UNSIGNED NOT NULL,
  added_by      BIGINT UNSIGNED NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (site_id, developer_id),
  KEY ix_dse_dev (developer_id),
  CONSTRAINT fk_dse_site FOREIGN KEY (site_id) REFERENCES developer_sites(id) ON DELETE CASCADE,
  CONSTRAINT fk_dse_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE,
  CONSTRAINT fk_dse_user FOREIGN KEY (added_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Facts found on official sites, matched to a project, awaiting editor review.
CREATE TABLE fact_candidates (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id        BIGINT UNSIGNED NOT NULL,
  site_id           BIGINT UNSIGNED NULL,
  kind              ENUM('address','configuration','price','location','rera_link') NOT NULL,
  value_json        LONGTEXT NOT NULL CHECK (JSON_VALID(value_json)),
  value_hash        CHAR(64) NOT NULL,                    -- sha256(kind|value|source_url): de-duplicates re-crawls
  evidence_snippet  VARCHAR(1000) NOT NULL,               -- exact text/JSON-LD excerpt the value was read from
  source_url        VARCHAR(1000) NOT NULL,
  retrieved_at      DATETIME NOT NULL,
  confidence        ENUM('indicative') NOT NULL DEFAULT 'indicative',
  match_method      ENUM('rera_id','name_developer') NOT NULL,
  matched_rera_id   VARCHAR(20) NULL,
  status            ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
  reviewed_by       BIGINT UNSIGNED NULL,
  reviewed_at       DATETIME NULL,
  review_note       VARCHAR(500) NULL,
  created_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_fc_project_hash (project_id, value_hash),
  KEY ix_fc_status (status, kind),
  KEY ix_fc_site (site_id),
  CONSTRAINT fk_fc_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_fc_site FOREIGN KEY (site_id) REFERENCES developer_sites(id) ON DELETE SET NULL,
  CONSTRAINT fk_fc_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
