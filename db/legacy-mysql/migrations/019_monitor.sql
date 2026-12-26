-- 019: monitoring runs (scripts/monitor-health.ts, /admin/health). One row per health-check run.
-- report_json holds the full report (check list, metrics); secrets are never stored (DB URL masked).
CREATE TABLE IF NOT EXISTS monitor_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  started_at DATETIME NOT NULL,
  finished_at DATETIME NOT NULL,
  duration_ms INT UNSIGNED NOT NULL DEFAULT 0,
  trigger_source VARCHAR(20) NOT NULL DEFAULT 'cli',
  base_url VARCHAR(200) NULL,
  overall ENUM('ok','warn','fail') NOT NULL,
  ok_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  warn_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  fail_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  pins_count INT NULL,
  quality_mean DECIMAL(6,2) NULL,
  overpass_up VARCHAR(300) NULL,
  report_json LONGTEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_monitor_runs_started (started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
