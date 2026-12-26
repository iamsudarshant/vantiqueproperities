-- 033_security_down.sql: reverses db/migrations/033_security.sql.
--
-- !! Run `npm run db:backup` (from apps/web) FIRST. This DROPS security_events, ip_blocks and security_settings and
-- everything in them (the security log, every manual/auto block and allowlist entry, and the admin's thresholds).
-- Rehearse on a scratch copy restored from the backup (e.g. vpapp_mmr_rbtest), never on the live database first.
--
-- It lives in db/rollback/, not db/migrations/, so the migration runner never applies it. Run it by hand:
--   mysql -u root vpapp_mmr < db/rollback/033_security_down.sql
--
-- Only the three 033 tables are dropped. audit_log rows with action 'security.*' are kept (audit history is never
-- deleted). After the rollback the app keeps working: the proxy and the security library fail open when the tables
-- are missing (no blocks, default thresholds, events dropped with a console warning).

DROP TABLE IF EXISTS security_events;
DROP TABLE IF EXISTS ip_blocks;
DROP TABLE IF EXISTS security_settings;

DELETE FROM schema_migrations WHERE filename = '033_security.sql';
