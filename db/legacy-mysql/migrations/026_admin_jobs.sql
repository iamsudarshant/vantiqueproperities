-- 026: Admin job runner ("Run now" buttons for the long-running collectors).
--  * admin_jobs: one row per requested run. kind is a key of the allowlist in apps/web/src/lib/jobs/kinds.ts; the
--    command line is NEVER stored or taken from the client, only the kind and its validated parameters (args_json).
--  * log_tail: last ~16 KB of stdout/stderr, with secrets redacted before it is written.
--  * admin_job_locks: one row per kind while a job of that kind is queued/running (primary key = kind), so two runs
--    of the same collector can never overlap. The runner deletes its lock when it finishes; a lock whose job is no
--    longer queued/running (or older than the kind's max runtime) is taken over.

CREATE TABLE IF NOT EXISTS admin_jobs (
  id            BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  kind          VARCHAR(40) NOT NULL,
  args_json     LONGTEXT NULL CHECK (args_json IS NULL OR JSON_VALID(args_json)),
  status        ENUM('queued','running','done','failed') NOT NULL DEFAULT 'queued',
  created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  started_at    DATETIME NULL,
  finished_at   DATETIME NULL,
  exit_code     INT NULL,
  pid           INT UNSIGNED NULL,
  log_tail      MEDIUMTEXT NULL,
  requested_by  BIGINT UNSIGNED NULL,
  KEY ix_admin_jobs_kind (kind, id),
  KEY ix_admin_jobs_status (status, id),
  CONSTRAINT fk_admin_jobs_user FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS admin_job_locks (
  kind       VARCHAR(40) NOT NULL PRIMARY KEY,
  job_id     BIGINT UNSIGNED NOT NULL,
  locked_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
