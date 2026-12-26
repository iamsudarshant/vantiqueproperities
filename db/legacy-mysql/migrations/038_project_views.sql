-- 038_project_views.sql
-- Project page-view counts for the "Visitors & leads" section of /admin/projects/[id] (owner request 2026-11-24).
-- Additive only and re-runnable (CREATE TABLE IF NOT EXISTS). Depends on projects. There was no page-view tracking
-- before this migration, so counts start from its deployment.
--
--  * project_view_daily: one row per project per IST calendar day; counts only (views, daily-unique visitors,
--    of whom signed-in customers). Written by POST /api/track/project-view with INSERT ... ON DUPLICATE KEY UPDATE.
--    The app never deletes these rows (ON DELETE CASCADE only if the project itself is deleted).
--  * project_view_seen: today's de-duplication set. visitor_hash = first 16 bytes of
--    HMAC-SHA256(AUTH_SECRET, "project-view|<day>|<user id or random visitor cookie>"), so it holds no IP address,
--    no User-Agent and nothing that links one day to the next. Rows older than the current IST day are pruned by
--    the app (lib/analytics/project-views.ts).
-- Rollback: db/rollback/038_project_views_down.sql (back up first).

CREATE TABLE IF NOT EXISTS project_view_daily (
  project_id          BIGINT UNSIGNED NOT NULL,
  day                 DATE NOT NULL,                     -- IST calendar day
  views               INT UNSIGNED NOT NULL DEFAULT 0,   -- counted page loads
  unique_visitors     INT UNSIGNED NOT NULL DEFAULT 0,   -- distinct visitors that day
  signed_in_visitors  INT UNSIGNED NOT NULL DEFAULT 0,   -- of unique_visitors: signed-in customers
  updated_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (project_id, day),
  KEY ix_pvd_day (day),
  CONSTRAINT fk_pvd_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS project_view_seen (
  day           DATE NOT NULL,
  project_id    BIGINT UNSIGNED NOT NULL,
  visitor_hash  BINARY(16) NOT NULL,
  PRIMARY KEY (day, project_id, visitor_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
