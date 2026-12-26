-- 008_list_indexes.sql
-- Indexes for the project list (src/lib/projects.ts listProjects):
--  * rera_registrations(project_id, registration_date, rera_id): covering index for the per-project
--    RERA-ID list and first/last registration date (index-only lookups instead of row reads).
--  * projects(is_published, latest_completion): completion-year filters and completion sorts.
--  * projects(is_published, total_units): units sort / min-units filter.

CREATE INDEX ix_rera_project_regdate ON rera_registrations (project_id, registration_date, rera_id);
CREATE INDEX ix_projects_pub_completion ON projects (is_published, latest_completion);
CREATE INDEX ix_projects_pub_units ON projects (is_published, total_units);
