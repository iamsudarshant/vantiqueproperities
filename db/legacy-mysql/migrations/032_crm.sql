-- 032_crm.sql
-- Sales CRM (docs/PRODUCTION_READY_PLAN.md F4, section 3.2). The CRM extends `enquiries` (a lead is an enquiry) and
-- `enquiry_events` (the activity timeline) instead of duplicating them. Additive only, re-runnable:
-- IF NOT EXISTS throughout, backfills skip rows that were already backfilled. Nothing is deleted.
-- Rollback: db/rollback/032_crm_down.sql (run `npm run db:backup` first).
--
--  * buyers: one person (deduplicated by a unique E.164 phone, owner decision 7). Soft delete via deleted_at.
--  * enquiries.stage: the Kanban stage. `status` stays and is kept in sync from stage by the app
--    (lib/crm/pipeline.ts statusForStage); `spam` remains a status-only flag (stage lost, lost_reason 'spam').
--  * lead_stage_history: every stage change (who, when, from, to). One backfilled row per existing enquiry.
--  * lead_contacts / lead_follow_ups / site_visits / lead_negotiations (append-only) / lead_closings (+ documents).
--    Closing documents hold a status only, never file contents or ID numbers.
--  * notifications: in-app only (owner decision 8), deduplicated by (user_id, dedupe_key).

-- ---------------------------------------------------------------------------
-- Buyers
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS buyers (
  id                      BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  full_name               VARCHAR(200) NOT NULL,
  phone                   VARCHAR(20)  NULL,                 -- E.164 (+91XXXXXXXXXX); unique
  email                   VARCHAR(254) NULL,
  whatsapp                VARCHAR(20)  NULL,                 -- E.164, when different from phone
  preferred_location      VARCHAR(200) NULL,
  preferred_property_type VARCHAR(60)  NULL,
  budget_band             VARCHAR(40)  NULL,
  purchase_purpose        ENUM('self_use','investment','both','other') NULL,
  funding_preference      ENUM('home_loan','self_funded','mixed','undecided') NULL,
  lead_source             VARCHAR(40)  NOT NULL DEFAULT 'website',
  assigned_to             BIGINT UNSIGNED NULL,
  notes                   TEXT NULL,
  created_by              BIGINT UNSIGNED NULL,
  created_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at              DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  deleted_at              DATETIME NULL,
  UNIQUE KEY uq_buyers_phone (phone),
  KEY ix_buyers_email (email),
  KEY ix_buyers_assignee (assigned_to),
  KEY ix_buyers_name (full_name),
  KEY ix_buyers_deleted (deleted_at),
  CONSTRAINT chk_buyers_contact CHECK (phone IS NOT NULL OR email IS NOT NULL),
  CONSTRAINT fk_buyers_assignee FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_buyers_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Projects a buyer is interested in (preferred project, enquired, visited, booked).
CREATE TABLE IF NOT EXISTS buyer_projects (
  buyer_id    BIGINT UNSIGNED NOT NULL,
  project_id  BIGINT UNSIGNED NOT NULL,
  relation    ENUM('interested','preferred','visited','booked') NOT NULL DEFAULT 'interested',
  created_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (buyer_id, project_id),
  KEY ix_bproj_project (project_id),
  CONSTRAINT fk_bproj_buyer FOREIGN KEY (buyer_id) REFERENCES buyers(id) ON DELETE CASCADE,
  CONSTRAINT fk_bproj_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
  CONSTRAINT fk_bproj_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Leads = enquiries (extended)
-- ---------------------------------------------------------------------------
ALTER TABLE enquiries
  ADD COLUMN IF NOT EXISTS buyer_id          BIGINT UNSIGNED NULL AFTER user_id,
  ADD COLUMN IF NOT EXISTS stage             ENUM('new_lead','contacted','follow_up','site_visit','negotiation','closing','won','lost','on_hold')
                                             NOT NULL DEFAULT 'new_lead' AFTER status,
  ADD COLUMN IF NOT EXISTS stage_changed_at  DATETIME NULL AFTER stage,
  ADD COLUMN IF NOT EXISTS priority          ENUM('low','normal','high','urgent') NOT NULL DEFAULT 'normal' AFTER stage_changed_at,
  ADD COLUMN IF NOT EXISTS lead_source       VARCHAR(40) NOT NULL DEFAULT 'website' AFTER priority,
  ADD COLUMN IF NOT EXISTS last_contact_at   DATETIME NULL AFTER assigned_to,
  ADD COLUMN IF NOT EXISTS next_follow_up_at DATETIME NULL AFTER last_contact_at,
  ADD COLUMN IF NOT EXISTS lost_reason       VARCHAR(300) NULL AFTER next_follow_up_at,
  ADD COLUMN IF NOT EXISTS on_hold_until     DATE NULL AFTER lost_reason,
  ADD COLUMN IF NOT EXISTS created_by        BIGINT UNSIGNED NULL AFTER on_hold_until,
  ADD COLUMN IF NOT EXISTS deleted_at        DATETIME NULL AFTER updated_at;

CREATE INDEX IF NOT EXISTS ix_enq_stage          ON enquiries (stage, stage_changed_at);
CREATE INDEX IF NOT EXISTS ix_enq_assignee_stage ON enquiries (assigned_to, stage);
CREATE INDEX IF NOT EXISTS ix_enq_buyer          ON enquiries (buyer_id);
CREATE INDEX IF NOT EXISTS ix_enq_next_fu        ON enquiries (next_follow_up_at);
CREATE INDEX IF NOT EXISTS ix_enq_source         ON enquiries (lead_source);
CREATE INDEX IF NOT EXISTS ix_enq_deleted        ON enquiries (deleted_at);
CREATE INDEX IF NOT EXISTS ix_ee_enquiry_time    ON enquiry_events (enquiry_id, created_at);

ALTER TABLE enquiries ADD CONSTRAINT fk_enq_buyer FOREIGN KEY IF NOT EXISTS (buyer_id) REFERENCES buyers(id) ON DELETE SET NULL;
ALTER TABLE enquiries ADD CONSTRAINT fk_enq_creator FOREIGN KEY IF NOT EXISTS (created_by) REFERENCES users(id) ON DELETE SET NULL;

-- Every stage change. from_stage NULL = the lead was created (or backfilled) in to_stage.
CREATE TABLE IF NOT EXISTS lead_stage_history (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id  BIGINT UNSIGNED NOT NULL,
  from_stage  VARCHAR(20) NULL,
  to_stage    VARCHAR(20) NOT NULL,
  actor_id    BIGINT UNSIGNED NULL,
  reason      VARCHAR(300) NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_lsh_enquiry (enquiry_id, created_at),
  KEY ix_lsh_to (to_stage, created_at),
  CONSTRAINT fk_lsh_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries(id) ON DELETE CASCADE,
  CONSTRAINT fk_lsh_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Contact attempts (date, method, outcome, notes). Append-only.
CREATE TABLE IF NOT EXISTS lead_contacts (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id    BIGINT UNSIGNED NOT NULL,
  actor_id      BIGINT UNSIGNED NULL,
  contacted_at  DATETIME NOT NULL,
  method        ENUM('call','whatsapp','email','sms','meeting','other') NOT NULL,
  outcome       ENUM('reached','no_answer','busy','call_back','interested','not_interested','wrong_number','other') NOT NULL,
  notes         TEXT NULL,
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_lc_enquiry (enquiry_id, contacted_at),
  CONSTRAINT fk_lc_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries(id) ON DELETE CASCADE,
  CONSTRAINT fk_lc_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Follow-ups. A lead can have many; notes are never overwritten (completion notes go in outcome_notes).
CREATE TABLE IF NOT EXISTS lead_follow_ups (
  id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id     BIGINT UNSIGNED NOT NULL,
  assigned_to    BIGINT UNSIGNED NULL,
  due_at         DATETIME NOT NULL,
  fu_type        ENUM('call','whatsapp','email','meeting','site_visit','other') NOT NULL DEFAULT 'call',
  notes          TEXT NULL,
  status         ENUM('pending','done','missed','cancelled') NOT NULL DEFAULT 'pending',
  completed_at   DATETIME NULL,
  completed_by   BIGINT UNSIGNED NULL,
  outcome_notes  TEXT NULL,
  created_by     BIGINT UNSIGNED NULL,
  created_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_lfu_enquiry (enquiry_id, due_at),
  KEY ix_lfu_status_due (status, due_at),
  KEY ix_lfu_assignee (assigned_to, status, due_at),
  CONSTRAINT fk_lfu_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries(id) ON DELETE CASCADE,
  CONSTRAINT fk_lfu_assignee FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_lfu_completer FOREIGN KEY (completed_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_lfu_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Site visits. A reschedule creates a new row pointing at the old one (rescheduled_from_id).
CREATE TABLE IF NOT EXISTS site_visits (
  id                   BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id           BIGINT UNSIGNED NOT NULL,
  project_id           BIGINT UNSIGNED NULL,
  assigned_to          BIGINT UNSIGNED NULL,
  visit_at             DATETIME NOT NULL,
  status               ENUM('scheduled','completed','rescheduled','cancelled','no_show') NOT NULL DEFAULT 'scheduled',
  feedback             TEXT NULL,
  notes                TEXT NULL,
  rescheduled_from_id  BIGINT UNSIGNED NULL,
  created_by           BIGINT UNSIGNED NULL,
  created_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY ix_sv_enquiry (enquiry_id, visit_at),
  KEY ix_sv_status_time (status, visit_at),
  KEY ix_sv_assignee (assigned_to, status, visit_at),
  CONSTRAINT fk_sv_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries(id) ON DELETE CASCADE,
  CONSTRAINT fk_sv_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE SET NULL,
  CONSTRAINT fk_sv_assignee FOREIGN KEY (assigned_to) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_sv_prev FOREIGN KEY (rescheduled_from_id) REFERENCES site_visits(id) ON DELETE SET NULL,
  CONSTRAINT fk_sv_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Offers and counter-offers (whole rupees). Append-only: the latest row is the current position.
CREATE TABLE IF NOT EXISTS lead_negotiations (
  id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id      BIGINT UNSIGNED NOT NULL,
  actor_id        BIGINT UNSIGNED NULL,
  offered_price   BIGINT UNSIGNED NULL,
  expected_price  BIGINT UNSIGNED NULL,
  offer_status    ENUM('discussing','offered','countered','accepted','rejected','withdrawn') NOT NULL DEFAULT 'discussing',
  notes           TEXT NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_ln_enquiry (enquiry_id, created_at),
  CONSTRAINT fk_ln_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries(id) ON DELETE CASCADE,
  CONSTRAINT fk_ln_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Documentation & closing: one row per lead.
CREATE TABLE IF NOT EXISTS lead_closings (
  id                     BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  enquiry_id             BIGINT UNSIGNED NOT NULL,
  verification_status    ENUM('pending','in_progress','verified','issues') NOT NULL DEFAULT 'pending',
  booking_status         ENUM('not_started','in_progress','done','not_applicable') NOT NULL DEFAULT 'not_started',
  agreement_status       ENUM('not_started','in_progress','done','not_applicable') NOT NULL DEFAULT 'not_started',
  payment_status         ENUM('not_started','in_progress','done','not_applicable') NOT NULL DEFAULT 'not_started',
  expected_closing_date  DATE NULL,
  actual_closing_date    DATE NULL,
  notes                  TEXT NULL,
  updated_by             BIGINT UNSIGNED NULL,
  created_at             DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at             DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_lcl_enquiry (enquiry_id),
  KEY ix_lcl_expected (expected_closing_date),
  CONSTRAINT fk_lcl_enquiry FOREIGN KEY (enquiry_id) REFERENCES enquiries(id) ON DELETE CASCADE,
  CONSTRAINT fk_lcl_updater FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Required documents and their status. Never the document itself or any ID number.
CREATE TABLE IF NOT EXISTS lead_closing_documents (
  id          BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  closing_id  BIGINT UNSIGNED NOT NULL,
  doc_type    VARCHAR(60) NOT NULL,
  status      ENUM('required','requested','submitted','verified','rejected','waived') NOT NULL DEFAULT 'required',
  notes       VARCHAR(500) NULL,
  updated_by  BIGINT UNSIGNED NULL,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_lcd_type (closing_id, doc_type),
  CONSTRAINT fk_lcd_closing FOREIGN KEY (closing_id) REFERENCES lead_closings(id) ON DELETE CASCADE,
  CONSTRAINT fk_lcd_updater FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- In-app notifications
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id      BIGINT UNSIGNED NOT NULL,
  kind         VARCHAR(40) NOT NULL,
  title        VARCHAR(200) NOT NULL,
  body         VARCHAR(500) NULL,
  link         VARCHAR(300) NULL,
  entity_type  VARCHAR(40) NULL,
  entity_id    VARCHAR(64) NULL,
  dedupe_key   VARCHAR(150) NOT NULL,
  read_at      DATETIME NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_notif_dedupe (user_id, dedupe_key),
  KEY ix_notif_user (user_id, read_at, created_at),
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- Backfill (skips enquiries that already have stage history, so a re-run changes nothing)
-- ---------------------------------------------------------------------------
UPDATE enquiries e
   SET e.stage = CASE e.status
         WHEN 'new' THEN 'new_lead'
         WHEN 'contacted' THEN 'contacted'
         WHEN 'qualified' THEN 'follow_up'
         WHEN 'visit' THEN 'site_visit'
         WHEN 'won' THEN 'won'
         ELSE 'lost' END,
       e.lost_reason = IF(e.status = 'spam', COALESCE(e.lost_reason, 'spam'), e.lost_reason),
       e.stage_changed_at = COALESCE(e.stage_changed_at, e.updated_at, e.created_at),
       e.updated_at = e.updated_at
 WHERE NOT EXISTS (SELECT 1 FROM lead_stage_history h WHERE h.enquiry_id = e.id);

UPDATE enquiries SET lead_source = 'contact_form', updated_at = updated_at
 WHERE subject IS NOT NULL AND lead_source = 'website';

INSERT INTO lead_stage_history (enquiry_id, from_stage, to_stage, actor_id, reason, created_at)
SELECT e.id, NULL, e.stage, NULL, 'backfill (032_crm)', e.created_at
  FROM enquiries e
 WHERE NOT EXISTS (SELECT 1 FROM lead_stage_history h WHERE h.enquiry_id = e.id);

-- Buyers from existing non-spam enquiries: one per E.164 phone (the earliest enquiry's name), then one per email for
-- email-only enquiries. Existing buyers are never overwritten.
INSERT IGNORE INTO buyers (full_name, phone, email, budget_band, lead_source, created_at)
SELECT e.name, e.phone, e.email, e.budget_band, e.lead_source, e.created_at
  FROM enquiries e
 WHERE e.buyer_id IS NULL AND e.status <> 'spam' AND e.phone REGEXP '^\\+[1-9][0-9]{7,14}$'
 ORDER BY e.id;

INSERT INTO buyers (full_name, email, budget_band, lead_source, created_at)
SELECT MIN(e.name), e.email, MIN(e.budget_band), MIN(e.lead_source), MIN(e.created_at)
  FROM enquiries e
 WHERE e.buyer_id IS NULL AND e.status <> 'spam' AND e.email IS NOT NULL
   AND (e.phone IS NULL OR NOT e.phone REGEXP '^\\+[1-9][0-9]{7,14}$')
   AND NOT EXISTS (SELECT 1 FROM buyers b WHERE b.email = e.email)
 GROUP BY e.email;

UPDATE enquiries e JOIN buyers b ON b.phone = e.phone
   SET e.buyer_id = b.id, e.updated_at = e.updated_at
 WHERE e.buyer_id IS NULL AND e.status <> 'spam';

UPDATE enquiries e
   JOIN (SELECT email, MIN(id) id FROM buyers WHERE phone IS NULL AND email IS NOT NULL GROUP BY email) b ON b.email = e.email
   SET e.buyer_id = b.id, e.updated_at = e.updated_at
 WHERE e.buyer_id IS NULL AND e.status <> 'spam';

INSERT IGNORE INTO buyer_projects (buyer_id, project_id, relation, created_at)
SELECT e.buyer_id, e.project_id, 'interested', MIN(e.created_at)
  FROM enquiries e
 WHERE e.buyer_id IS NOT NULL AND e.project_id IS NOT NULL
 GROUP BY e.buyer_id, e.project_id;
