-- 028: Area-first explore list (owner request 2026-11-18).
--  * projects.area_rank: 1 Malad, 2 Kandivali, 3 Goregaon, 4 Jogeshwari, 5 Andheri, 6 Borivali, 99 elsewhere.
--    NULL = not computed yet. The value is derived (never edited): apps/web/src/lib/area-rank.ts holds the rules and
--    apps/web/src/lib/area-rank-db.ts fills NULL rows (on the next list request, and via `npm run areas:rank`).
--  * The explore list's default sort is ORDER BY area_rank, then the existing relevance order, so pagination is stable.
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS area_rank TINYINT UNSIGNED NULL DEFAULT NULL AFTER pincode,
  ADD INDEX IF NOT EXISTS ix_projects_pub_area (is_published, area_rank);
