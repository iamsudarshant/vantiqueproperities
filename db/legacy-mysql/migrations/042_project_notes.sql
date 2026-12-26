-- 042: staff notes on a project (owner request 2026-12-16). Any signed-in staff member adds a note; notes are shown
-- only to signed-in staff (never on public surfaces); only an admin deletes one. Deletion is soft (kept for audit).

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS project_notes (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id  BIGINT UNSIGNED NOT NULL,
  body        TEXT NOT NULL,
  created_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  deleted_at  DATETIME NULL,
  deleted_by  BIGINT UNSIGNED NULL,
  KEY ix_pnote_project (project_id, deleted_at, created_at),
  CONSTRAINT fk_pnote_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_pnote_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_pnote_deleter FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
