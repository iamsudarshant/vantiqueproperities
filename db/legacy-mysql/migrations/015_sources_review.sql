-- 015_sources_review.sql
-- Agents E (litigation), F (market listings) and H (location & valuation): review notes and licence tracking.
-- Idempotent column additions (MariaDB IF NOT EXISTS) so a parallel migration touching the same tables cannot collide.

-- Reviewer note when a conflict is resolved (maharera_wins / accepted_b / dismissed).
ALTER TABLE conflict_log
  ADD COLUMN IF NOT EXISTS resolution_note VARCHAR(1000) NULL AFTER resolution;

-- Litigation: how the row arrived and the reviewer's note. Judgment text is never stored (link only).
ALTER TABLE litigation
  ADD COLUMN IF NOT EXISTS entry_kind ENUM('csv_import','manual') NULL AFTER source_url,
  ADD COLUMN IF NOT EXISTS review_note VARCHAR(1000) NULL AFTER reviewed_at;

-- Market listings: the licence / agreement under which a feed row was supplied (portals are policy_excluded otherwise).
ALTER TABLE market_listings
  ADD COLUMN IF NOT EXISTS licence_ref VARCHAR(200) NULL AFTER source_kind;

-- Ready-reckoner rates: who entered them and when (manual entry / CSV from the official publication only).
ALTER TABLE ready_reckoner_rates
  ADD COLUMN IF NOT EXISTS entered_by BIGINT UNSIGNED NULL,
  ADD COLUMN IF NOT EXISTS created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;
