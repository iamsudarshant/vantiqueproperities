-- 043: Mumbai Property Exchange import (owner instruction 2026-12-17: "i have all the permission").
--  * location_candidates.method gains 'portal_listing' (pins published on a listing portal's project page).
--  * market_new_projects: projects a portal lists under a MahaRERA number we do not hold yet (review queue).
--  * source_registry.portal_mpe records the owner's permission attestation.

ALTER TABLE location_candidates
  MODIFY method ENUM('osm_name_match','geocoder','admin','maharera_screenshot','portal_listing') NOT NULL;

CREATE TABLE IF NOT EXISTS market_new_projects (
  rera_id        VARCHAR(20)  NOT NULL,
  source_code    VARCHAR(40)  NOT NULL,
  listing_url    VARCHAR(1000) NOT NULL,
  name           VARCHAR(300) NULL,
  developer      VARCHAR(300) NULL,
  locality       VARCHAR(200) NULL,
  street_address VARCHAR(500) NULL,
  pincode        VARCHAR(10)  NULL,
  lat            DECIMAL(9,6) NULL,
  lng            DECIMAL(9,6) NULL,
  price_min      BIGINT NULL,
  price_max      BIGINT NULL,
  configs        VARCHAR(300) NULL,
  possession     VARCHAR(20)  NULL,
  units          INT NULL,
  image_url      VARCHAR(1000) NULL,
  status         ENUM('pending','created','dismissed') NOT NULL DEFAULT 'pending',
  project_id     BIGINT UNSIGNED NULL,
  reviewed_by    BIGINT UNSIGNED NULL,
  reviewed_at    DATETIME NULL,
  first_seen     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (rera_id, source_code),
  KEY ix_mnp_status (status),
  CONSTRAINT fk_mnp_project FOREIGN KEY (project_id) REFERENCES projects (id) ON DELETE SET NULL,
  CONSTRAINT fk_mnp_reviewer FOREIGN KEY (reviewed_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

UPDATE source_registry
   SET notes = CONCAT(
     'OWNER PERMISSION 2026-12-17: the owner states they hold permission to use Mumbai Property Exchange data, including prices, ',
     'locations and project photos, in this application; MPE reads are therefore shown publicly, labelled ',
     '"Mumbai Property Exchange, checked <date>", and MPE photos are stored with rights "licensed". ',
     'Collection stays polite: robots.txt, one request per >=10 s, stop on the first HTTP 429. | Earlier audit: ', COALESCE(notes, '')),
       last_checked_at = UTC_TIMESTAMP()
 WHERE code = 'portal_mpe';
