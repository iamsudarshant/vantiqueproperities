-- 005_location_candidates.sql
-- Proposed project locations from open sources (OSM name match, geocoder) awaiting editor review.
-- Nothing here is shown publicly until approved; approval copies the point into projects/project_locations.

CREATE TABLE location_candidates (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id     BIGINT UNSIGNED NOT NULL,
  lat            DECIMAL(9,6) NOT NULL,
  lng            DECIMAL(9,6) NOT NULL,
  method         ENUM('osm_name_match','geocoder','admin') NOT NULL,
  score          DECIMAL(3,2) NOT NULL,              -- 0..1, see docs/DATA_SOURCES_POLICY.md
  evidence_json  LONGTEXT NULL CHECK (evidence_json IS NULL OR JSON_VALID(evidence_json)),
  source_id      BIGINT UNSIGNED NOT NULL,
  source_ref     VARCHAR(1000) NULL,                  -- e.g. https://www.openstreetmap.org/way/123
  status         ENUM('pending','approved','rejected','superseded') NOT NULL DEFAULT 'pending',
  reviewed_by    BIGINT UNSIGNED NULL,
  reviewed_at    DATETIME NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_lc_project_ref (project_id, source_ref(255)),
  KEY ix_lc_status_score (status, score),
  CONSTRAINT chk_lc_mmr CHECK (lat BETWEEN 18.0 AND 20.5 AND lng BETWEEN 72.0 AND 74.0),
  CONSTRAINT fk_lc_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_lc_source FOREIGN KEY (source_id) REFERENCES sources(id),
  CONSTRAINT fk_lc_reviewer FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
