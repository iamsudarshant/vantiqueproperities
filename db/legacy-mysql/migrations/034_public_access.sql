-- 034_public_access.sql
-- Admin-controlled public access on the project page (owner request 2026-11-23, docs/PRODUCTION_READY_PLAN.md §6 F11).
-- One row = one admin decision for one registry item (lib/access.ts PUBLIC_ACCESS_REGISTRY): a section (e.g. "m-land")
-- or a field (e.g. "facts.units") is public (1) or locked (0) for anonymous / signed-in buyer visitors.
--   project_id NULL  -> global rule (all projects)
--   project_id = N   -> override for project N (wins over the global rule)
--   is_public NULL  -> no rule ("reset to default" / "inherit global"): rows are never deleted, so the table keeps
--                       who last touched each item; the full history is in audit_log (access.rule.set / .reset).
-- No rows = registry defaults (public: header, overview, key facts without address/location, MahaRERA registration).
-- Staff (agent and above) always see everything; items marked lockable:false in the registry ignore these rows.
-- Additive and re-runnable. Rollback: db/rollback/034_public_access_down.sql (run `npm run db:backup` first).

CREATE TABLE IF NOT EXISTS public_access_rules (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  project_id  BIGINT UNSIGNED NULL,
  -- 0 for a global rule, else the project id: lets one UNIQUE key cover both scopes (NULLs never collide in a UNIQUE key).
  scope_id    BIGINT UNSIGNED AS (IFNULL(project_id, 0)) PERSISTENT,
  target_key  VARCHAR(100) NOT NULL,
  is_public   TINYINT(1) NULL,
  updated_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY ux_par_scope_key (scope_id, target_key),
  KEY ix_par_project (project_id),
  -- RESTRICT (default) on purpose: projects are never deleted, and MariaDB forbids CASCADE / SET NULL on the base
  -- column of a stored generated column.
  CONSTRAINT fk_par_project FOREIGN KEY (project_id) REFERENCES projects(id),
  CONSTRAINT fk_par_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
