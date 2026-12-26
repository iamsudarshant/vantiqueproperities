-- 036_security_blocks.sql
-- Auto-blocking ON with 30-minute blocks and grouped block incidents (owner decision 2026-11-24, docs/SECURITY.md).
-- Additive only and re-runnable (IF NOT EXISTS / INSERT IGNORE / guarded UPDATE). Depends on 033 (ip_blocks,
-- security_settings).
--
--  * security_block_incidents: one row per automatic block, with what the address did (paths with counts, user
--    agents, request count and window), why (rule, reasons, risk score), the block (start, expiry, repeat number)
--    and the country only when a trusted edge header supplied it. Grouped per offender on /admin/security.
--    Rows are never deleted by the app; unblocking revokes the linked ip_blocks row (revoked_at / revoked_by).
--    The raw IP is stored, as in ip_blocks, so an admin can act on it (security_events keeps only a keyed hash).
--  * security_settings:
--      auto_block_enabled -> '1', but only while it still holds the shipped 033 default ('0' never edited by an
--        admin, updated_by IS NULL). An admin's explicit choice is kept.
--      auto_block_minutes  '30' (every automatic block; a repeat offence after expiry gets a new 30-minute block).
--      auto_block_loopback '0'  (test-only; honoured only outside production or on the E2E server).
--    block_base_minutes / block_max_minutes (033, escalating blocks) are left in place but no longer read.
-- Rollback: db/rollback/036_security_blocks_down.sql (back up first).

CREATE TABLE IF NOT EXISTS security_block_incidents (
  id               BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  block_id         BIGINT UNSIGNED NULL,               -- ip_blocks row created for this incident
  ip               VARCHAR(64) NOT NULL,               -- normalised address ("203.0.113.7", "2001:db8::1")
  ip_hash          CHAR(64) NULL,                      -- sha256(AUTH_SECRET:ip), joins to security_events.ip_hash
  network          VARCHAR(64) NULL,                   -- /24 (IPv4) or /48 (IPv6), for grouping
  ua_fingerprint   CHAR(16) NULL,                      -- sha256 of the version-stripped main User-Agent, for grouping
  user_agents_json LONGTEXT NULL CHECK (user_agents_json IS NULL OR JSON_VALID(user_agents_json)),  -- [{ua, count}]
  paths_json       LONGTEXT NULL CHECK (paths_json IS NULL OR JSON_VALID(paths_json)),              -- [{path, count}]
  request_count    INT UNSIGNED NOT NULL DEFAULT 0,    -- requests seen in the window before the block
  window_seconds   INT UNSIGNED NOT NULL DEFAULT 0,    -- last_seen_at - first_seen_at
  rule             VARCHAR(80) NULL,                   -- strongest reason (the rule that fired)
  reasons_json     LONGTEXT NULL CHECK (reasons_json IS NULL OR JSON_VALID(reasons_json)),          -- ["5 rate-limit strike(s) ... (+80)", ...]
  risk_score       SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  first_seen_at    DATETIME NULL,
  last_seen_at     DATETIME NULL,
  blocked_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at       DATETIME NULL,
  repeat_number    INT UNSIGNED NOT NULL DEFAULT 1,    -- 1 = first offence of this address, 2 = blocked again, ...
  country          CHAR(2) NULL,                       -- from CF-IPCountry / X-Vercel-IP-Country only; no geo lookup
  ip_source        VARCHAR(20) NULL,                   -- how the IP was resolved (xff-direct, xff-trusted, cf-connecting-ip, vercel)
  created_at       DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY ix_sbi_ip_blocked (ip, blocked_at),
  KEY ix_sbi_network (network),
  KEY ix_sbi_ua (ua_fingerprint),
  KEY ix_sbi_blocked (blocked_at),
  KEY ix_sbi_block (block_id),
  CONSTRAINT fk_sbi_block FOREIGN KEY (block_id) REFERENCES ip_blocks(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Auto-blocking ON unless an admin has explicitly chosen a value.
UPDATE security_settings SET v = '1' WHERE k = 'auto_block_enabled' AND v = '0' AND updated_by IS NULL;

INSERT IGNORE INTO security_settings (k, v) VALUES
  ('auto_block_enabled',  '1'),
  ('auto_block_minutes',  '30'),
  ('auto_block_loopback', '0');
