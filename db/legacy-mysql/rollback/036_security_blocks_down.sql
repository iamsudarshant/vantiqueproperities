-- 036_security_blocks_down.sql: reverses db/migrations/036_security_blocks.sql.
--
-- !! Run `npm run db:backup` (from apps/web) FIRST. This DROPS security_block_incidents and every block incident in
-- it (the per-offender history on /admin/security). Rehearse on a scratch copy restored from the backup, never on
-- the live database first.
--
-- It lives in db/rollback/, not db/migrations/, so the migration runner never applies it. Run it by hand:
--   mysql -u root vpapp_mmr < db/rollback/036_security_blocks_down.sql
--
-- ip_blocks rows (including the automatic blocks 036 created) and audit_log are kept. auto_block_enabled goes back
-- to log-only only if no admin has edited it since (updated_by IS NULL). The previous app build reads
-- block_base_minutes / block_max_minutes again, which 036 never touched.

DROP TABLE IF EXISTS security_block_incidents;

UPDATE security_settings SET v = '0' WHERE k = 'auto_block_enabled' AND v = '1' AND updated_by IS NULL;
DELETE FROM security_settings WHERE k IN ('auto_block_minutes', 'auto_block_loopback') AND updated_by IS NULL;

DELETE FROM schema_migrations WHERE filename = '036_security_blocks.sql';
