-- Rollback of 037_media_sources.sql. Run `npm run db:backup` first.
-- Drops the candidate queue and run log only. Stored files and media_assets rows created by --apply runs are KEPT
-- (they are ordinary media rows: link_only rows are never public; review them in Admin -> Assets or leave them).
-- The source_registry rows added by 037 are removed (they were created by 037 and nothing else references them).
SET NAMES utf8mb4;
DROP TABLE IF EXISTS media_source_candidates;
DROP TABLE IF EXISTS media_source_runs;
DELETE FROM source_registry WHERE code IN ('media_developer_site','media_developer_youtube','media_brochure_pdf','media_wikimedia_commons','media_openverse','media_mapillary','media_maharera_photos');
DELETE FROM schema_migrations WHERE filename = '037_media_sources.sql';
