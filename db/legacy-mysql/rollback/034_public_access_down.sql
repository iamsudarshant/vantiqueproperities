-- 034_public_access_down.sql — rollback for db/migrations/034_public_access.sql.
-- NOT applied by the migration runner (it lives outside db/migrations on purpose). Run by hand only:
--   1. npm run db:backup            (from apps/web; keep the dump: the admin's access rules are lost otherwise)
--   2. mysql -u root vpapp_mmr < db/rollback/034_public_access_down.sql
-- Effect: the project page falls back to the registry defaults in lib/access.ts (the code tolerates a missing table:
-- getPublicAccess() fails open to the defaults, which keep the F1 lock).

DROP TABLE IF EXISTS public_access_rules;
DELETE FROM schema_migrations WHERE filename = '034_public_access.sql';
