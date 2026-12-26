-- 047: Reference documents per registration (owner request 2026-12-17: "attach documents as well for reference").
-- Links an original source file (PDF / image under projects/) to a registration with a readable title, document
-- date, category and one-line summary. TEAM ONLY: the project page lists these only for signed-in staff, and the
-- files themselves are served by /api/admin/dd/files/:id (agent+ only, rate-limited, audited). The owner decision
-- of 2026-11-18 (no public Documents / Approvals sections) is unchanged.

CREATE TABLE IF NOT EXISTS project_reference_docs (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  rera_id        VARCHAR(20)  NOT NULL,
  source_file_id BIGINT UNSIGNED NOT NULL,
  category       ENUM('approval','title','litigation','declaration','progress','agreement','technical','other') NOT NULL DEFAULT 'other',
  title          VARCHAR(300) NOT NULL,
  doc_date       DATE NULL,
  summary        VARCHAR(600) NULL,
  created_by     BIGINT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_prd (rera_id, source_file_id),
  CONSTRAINT fk_prd_rera FOREIGN KEY (rera_id) REFERENCES rera_registrations (rera_id) ON DELETE CASCADE,
  CONSTRAINT fk_prd_file FOREIGN KEY (source_file_id) REFERENCES source_files (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
