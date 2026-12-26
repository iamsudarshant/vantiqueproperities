-- 038_project_views_down.sql: reverses db/migrations/038_project_views.sql.
--
-- !! Run `npm run db:backup` (from apps/web) FIRST. This DROPS project_view_daily, i.e. every project page-view
-- count collected since 038 was deployed (they cannot be rebuilt: no raw visit log is kept). Rehearse on a scratch
-- copy restored from the backup, never on the live database first.
--
-- It lives in db/rollback/, not db/migrations/, so the migration runner never applies it. Run it by hand:
--   mysql -u root vpapp_mmr < db/rollback/038_project_views_down.sql
--
-- The previous app build never reads these tables. Remove the beacon route (/api/track/project-view) together
-- with this rollback, or its inserts will fail (they are fail-quiet and never break the project page).

DROP TABLE IF EXISTS project_view_seen;
DROP TABLE IF EXISTS project_view_daily;

DELETE FROM schema_migrations WHERE filename = '038_project_views.sql';
