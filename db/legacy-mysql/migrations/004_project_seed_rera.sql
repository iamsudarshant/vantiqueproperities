-- 004_project_seed_rera.sql
-- The RERA registration a project record was first created from. Used to link a newly created
-- project to its registration in one indexed join, and as a stable reference if names change.
ALTER TABLE projects
  ADD COLUMN seed_rera_id VARCHAR(20) NULL AFTER slug,
  ADD UNIQUE KEY uq_projects_seed_rera (seed_rera_id);
