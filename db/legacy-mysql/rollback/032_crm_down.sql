-- 032_crm_down.sql: reverses db/migrations/032_crm.sql.
--
-- !! Run `npm run db:backup` (from apps/web) FIRST. This DROPS the CRM tables and columns and everything in them
-- (buyers, stage history, contacts, follow-ups, site visits, negotiations, closings, notifications).
-- Rehearse on a scratch copy restored from the backup (e.g. vpapp_mmr_rbtest), never on the live database first.
--
-- It lives in db/rollback/, not db/migrations/, so the migration runner never applies it. Run it by hand:
--   mysql -u root vpapp_mmr < db/rollback/032_crm_down.sql
--
-- enquiries.status was kept in sync with the stage throughout, so the pre-032 status workflow keeps working after
-- the rollback. audit_log rows with action 'crm.*' are kept (audit history is never deleted).

DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS lead_closing_documents;
DROP TABLE IF EXISTS lead_closings;
DROP TABLE IF EXISTS lead_negotiations;
DROP TABLE IF EXISTS site_visits;
DROP TABLE IF EXISTS lead_follow_ups;
DROP TABLE IF EXISTS lead_contacts;
DROP TABLE IF EXISTS lead_stage_history;
DROP TABLE IF EXISTS buyer_projects;

ALTER TABLE enquiries DROP FOREIGN KEY IF EXISTS fk_enq_buyer;
ALTER TABLE enquiries DROP FOREIGN KEY IF EXISTS fk_enq_creator;

-- ix_enq_assignee_stage (assigned_to, stage) replaced the implicit index behind fk_enq_assignee; recreate that
-- index before dropping it, or MariaDB refuses ("needed in a foreign key constraint").
CREATE INDEX IF NOT EXISTS fk_enq_assignee ON enquiries (assigned_to);
DROP INDEX IF EXISTS ix_enq_stage ON enquiries;
DROP INDEX IF EXISTS ix_enq_assignee_stage ON enquiries;
DROP INDEX IF EXISTS ix_enq_buyer ON enquiries;
DROP INDEX IF EXISTS ix_enq_next_fu ON enquiries;
DROP INDEX IF EXISTS ix_enq_source ON enquiries;
DROP INDEX IF EXISTS ix_enq_deleted ON enquiries;
DROP INDEX IF EXISTS ix_ee_enquiry_time ON enquiry_events;
-- MariaDB may have created a plain index for the FK columns under the constraint names.
DROP INDEX IF EXISTS fk_enq_buyer ON enquiries;
DROP INDEX IF EXISTS fk_enq_creator ON enquiries;

ALTER TABLE enquiries
  DROP COLUMN IF EXISTS buyer_id,
  DROP COLUMN IF EXISTS stage,
  DROP COLUMN IF EXISTS stage_changed_at,
  DROP COLUMN IF EXISTS priority,
  DROP COLUMN IF EXISTS lead_source,
  DROP COLUMN IF EXISTS last_contact_at,
  DROP COLUMN IF EXISTS next_follow_up_at,
  DROP COLUMN IF EXISTS lost_reason,
  DROP COLUMN IF EXISTS on_hold_until,
  DROP COLUMN IF EXISTS created_by,
  DROP COLUMN IF EXISTS deleted_at;

DROP TABLE IF EXISTS buyers;

DELETE FROM schema_migrations WHERE filename = '032_crm.sql';
