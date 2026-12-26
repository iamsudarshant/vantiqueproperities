-- 040: email outbox (gap analysis C1 / A2, 2026-12-16).
-- Failed sales-inbox emails for enquiries are retried with backoff; staff get email copies of their in-app notifications.
-- Additive and re-runnable.

ALTER TABLE enquiries
  ADD COLUMN IF NOT EXISTS notify_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER notified_at,
  ADD COLUMN IF NOT EXISTS notify_next_at DATETIME NULL AFTER notify_attempts;

ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS emailed_at DATETIME NULL AFTER read_at,
  ADD COLUMN IF NOT EXISTS email_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER emailed_at;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS email_alerts TINYINT(1) NOT NULL DEFAULT 1 AFTER marketing_consent;

CREATE INDEX IF NOT EXISTS ix_enquiries_notify ON enquiries (notified_at, notify_next_at);
CREATE INDEX IF NOT EXISTS ix_notifications_email ON notifications (emailed_at, created_at);

-- Background job heartbeat (outbox, backups): last run and outcome, shown in Admin → Launch checklist.
CREATE TABLE IF NOT EXISTS job_heartbeats (
  job VARCHAR(40) NOT NULL PRIMARY KEY,
  last_run_at DATETIME NOT NULL,
  last_ok_at DATETIME NULL,
  last_error VARCHAR(500) NULL,
  detail_json JSON NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
