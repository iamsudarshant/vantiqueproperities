-- 033_security.sql
-- Security and anti-scraping (docs/PRODUCTION_READY_PLAN.md F8). Additive only, re-runnable (IF NOT EXISTS / INSERT
-- IGNORE throughout). Independent of 032: neither migration references the other's tables.
--
--  * security_events: structured security log (rate limits, auth failures, authz denials, bot-risk decisions,
--    blocks, exports). No raw IP address is stored: ip_hash is sha256(AUTH_SECRET:ip) and ip_prefix is the coarse
--    network (/24 for IPv4, /48 for IPv6). Never holds passwords, PINs, OTP codes, tokens or cookies.
--    Retention: 90 days via scripts/security-cleanup.ts (dry-run unless --apply).
--  * ip_blocks: manual and automatic temporary blocks plus the allowlist ('allow' always wins over 'block').
--    Rows are never deleted by the app: an unblock sets revoked_at/revoked_by, an expiry is just expires_at.
--  * security_settings: admin-editable thresholds (k/v). Defaults below; auto-blocking ships in LOG-ONLY mode
--    (auto_block_enabled = 0): the risk engine records what it would have blocked without blocking anyone.
-- Rollback: db/rollback/033_security_down.sql (back up first).

CREATE TABLE IF NOT EXISTS security_events (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  category     ENUM('auth','rate_limit','authz','bot','block','export','admin','system') NOT NULL,
  severity     ENUM('info','low','medium','high','critical') NOT NULL DEFAULT 'info',
  event        VARCHAR(80) NOT NULL,
  ip_hash      CHAR(64) NULL,
  ip_prefix    VARCHAR(64) NULL,
  user_id      BIGINT UNSIGNED NULL,
  route        VARCHAR(300) NULL,
  ua           VARCHAR(300) NULL,
  detail_json  LONGTEXT NULL CHECK (detail_json IS NULL OR JSON_VALID(detail_json)),
  request_id   VARCHAR(40) NULL,
  KEY ix_se_created (created_at),
  KEY ix_se_ip_created (ip_hash, created_at),
  KEY ix_se_category_created (category, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ip_blocks (
  id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ip_or_cidr   VARCHAR(64) NOT NULL,                -- "203.0.113.7", "203.0.113.0/24", "2001:db8::/48"
  ip_hash      CHAR(64) NULL,                       -- sha256(AUTH_SECRET:ip) for single addresses (event lookups)
  kind         ENUM('block','allow') NOT NULL DEFAULT 'block',
  reason       VARCHAR(500) NOT NULL,
  source       ENUM('manual','auto') NOT NULL DEFAULT 'manual',
  rule         VARCHAR(80) NULL,                    -- auto blocks: the rule/threshold that fired
  created_by   BIGINT UNSIGNED NULL,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at   DATETIME NULL,                       -- NULL = until revoked (manual only; auto blocks always expire)
  revoked_at   DATETIME NULL,
  revoked_by   BIGINT UNSIGNED NULL,
  KEY ix_ipb_kind_expires (kind, expires_at),
  KEY ix_ipb_ip (ip_or_cidr),
  KEY ix_ipb_hash (ip_hash),
  CONSTRAINT fk_ipb_creator FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_ipb_revoker FOREIGN KEY (revoked_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS security_settings (
  k            VARCHAR(80) PRIMARY KEY,
  v            VARCHAR(500) NOT NULL,
  updated_by   BIGINT UNSIGNED NULL,
  updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_secset_user FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Defaults (mirrors DEFAULT_SETTINGS in apps/web/src/lib/security/admin.ts). INSERT IGNORE keeps admin edits.
INSERT IGNORE INTO security_settings (k, v) VALUES
  ('auto_block_enabled',      '0'),     -- 0 = log-only (owner decision 2026-11-23)
  ('page_per_min',            '120'),   -- anonymous page views per IP per minute (prefetches weigh 0.2)
  ('page_burst_10s',          '40'),
  ('api_per_min',             '300'),   -- all /api/* per IP per minute (routes add their own tighter limits)
  ('post_per_min',            '60'),    -- form posts / server actions per IP per minute
  ('crawler_per_min',         '600'),   -- verified Googlebot / Bingbot
  ('risk_block_score',        '80'),    -- auto-block (or log "would block") at or above this score
  ('strikes_to_block',        '5'),     -- 429s within 10 minutes before the rate-limit signal is maxed
  ('block_base_minutes',      '15'),    -- first auto block; doubles per prior auto block in 7 days
  ('block_max_minutes',       '1440'),
  ('events_retention_days',   '90');
