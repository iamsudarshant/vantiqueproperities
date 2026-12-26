-- 018_market.sql
-- Market data (price, configurations, carpet areas, possession) per project: see docs/MARKET_DATA.md.
--  * market_listings gains provenance columns (source, confidence, extraction method, match, public-display flag) and
--    a third source kind: 'automated' (only for sites whose robots.txt AND terms permit it; audit 2026-11-17).
--  * project_public_price caches the best PUBLIC price per project (verified / developer_claim / cited manual entry)
--    for the map card. The project page computes it live; this table is refreshed by lib/market (and npm run market:refresh).
--  * source_registry gets one row per portal with the audit verdict.
-- Idempotent column additions (MariaDB IF NOT EXISTS).

ALTER TABLE market_listings
  MODIFY COLUMN source_kind ENUM('licensed_feed','manual','automated') NOT NULL,
  ADD COLUMN IF NOT EXISTS source_code VARCHAR(40) NULL AFTER portal,
  ADD COLUMN IF NOT EXISTS entry_group VARCHAR(80) NULL AFTER source_code,
  ADD COLUMN IF NOT EXISTS carpet_sqft_min DECIMAL(10,2) NULL AFTER carpet_sqft_claimed,
  ADD COLUMN IF NOT EXISTS carpet_sqft_max DECIMAL(10,2) NULL AFTER carpet_sqft_min,
  ADD COLUMN IF NOT EXISTS price_basis ENUM('all_inclusive','base','unknown') NOT NULL DEFAULT 'unknown' AFTER price_per_sqft,
  ADD COLUMN IF NOT EXISTS price_on_request TINYINT(1) NOT NULL DEFAULT 0 AFTER price_basis,
  -- verified = MahaRERA filing; developer_claim = developer's own site/brochure; manual_cited = staff read it on a cited page;
  -- portal_claim = automated read of a portal (never public); licensed_feed = owner-supplied licensed feed.
  ADD COLUMN IF NOT EXISTS confidence ENUM('verified','developer_claim','manual_cited','portal_claim','licensed_feed') NULL AFTER licence_ref,
  ADD COLUMN IF NOT EXISTS extraction_method ENUM('manual','html_jsonld','html_text','licensed_feed') NULL AFTER confidence,
  ADD COLUMN IF NOT EXISTS display_public TINYINT(1) NOT NULL DEFAULT 0 AFTER extraction_method,
  ADD COLUMN IF NOT EXISTS match_method ENUM('rera_on_page','name_locality_developer','manual_pick') NULL AFTER rera_verified_on_page,
  ADD COLUMN IF NOT EXISTS match_score DECIMAL(3,2) NULL AFTER match_method,
  ADD COLUMN IF NOT EXISTS observed_on DATE NULL AFTER fetched_at,
  ADD COLUMN IF NOT EXISTS evidence_json LONGTEXT NULL CHECK (evidence_json IS NULL OR JSON_VALID(evidence_json)),
  ADD COLUMN IF NOT EXISTS notes VARCHAR(1000) NULL,
  ADD COLUMN IF NOT EXISTS entered_by BIGINT UNSIGNED NULL,
  ADD KEY IF NOT EXISTS ix_ml_group (entry_group),
  ADD KEY IF NOT EXISTS ix_ml_source_url (source_code, listing_url(191)),
  ADD KEY IF NOT EXISTS ix_ml_public (rera_id, display_public);

-- Best public price per project (map card cache). project_price_snapshot = projects.price_min_inr at refresh time:
-- if a configuration price changes elsewhere, the snapshot no longer matches and readers fall back to projects.*.
CREATE TABLE IF NOT EXISTS project_public_price (
  project_id              BIGINT UNSIGNED PRIMARY KEY,
  price_min_inr           BIGINT NULL,
  price_max_inr           BIGINT NULL,
  basis                   ENUM('verified','developer_claim','staff_cited','manual_cited') NOT NULL,
  source_name             VARCHAR(200) NOT NULL,
  source_url              VARCHAR(1000) NULL,
  as_of                   DATE NOT NULL,
  price_basis             ENUM('all_inclusive','base','unknown') NOT NULL DEFAULT 'unknown',
  project_price_snapshot  BIGINT NULL,
  refreshed_at            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_ppp_project FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Per-portal verdicts from the compliance audit of 2026-11-17 (docs/MARKET_DATA.md has the clause quotes).
INSERT INTO source_registry (code, name, base_url, agent, access, notes, last_checked_at) VALUES
('portal_housiey', 'Housiey', 'https://housiey.com/', 'F', 'automated',
 'robots.txt (User-agent: *) allows /projects/ (disallows /project/, /proj/, /api/, /admin/ …). No terms-of-use page is published (only /disclaimer and /privacy-policy, neither restricts automated access). Content-Signal: search=yes, ai-input=yes, ai-train=no, use=reference. Facts only (price, BHK, carpet, possession, RERA); stored as portal_claim, never shown publicly; no images.', UTC_TIMESTAMP()),
('portal_mpe', 'Mumbai Property Exchange', 'https://www.mumbaipropertyexchange.com/', 'F', 'automated',
 'robots.txt (User-agent: *) allows /project/ (disallows /admin/, /api/, /images/, /asset/, /filter, /search$). Terms (/about/terms) and /disclaimer contain no prohibition on automated access; "All rights reserved". Prices self-described as indicative. Facts only; portal_claim; never public; no images.', UTC_TIMESTAMP()),
('portal_magicbricks', 'MagicBricks', 'https://www.magicbricks.com/', 'F', 'manual_only',
 'Terms (property.magicbricks.com/terms/terms.html): "Use of automated software to extract or download data from the Site is prohibited without prior written consent"; "using bots, scrapers, or similar tools without permission is strictly prohibited". Manual reference only; not displayed publicly (terms claim IP in listings).', UTC_TIMESTAMP()),
('portal_nobroker', 'NoBroker', 'https://www.nobroker.in/', 'F', 'manual_only',
 'Terms (/terms-and-condition) forbid making content "available to any third party … in any way" and accessing the Service to "build a product competitive with the Service". Manual internal reference only; not displayed publicly.', UTC_TIMESTAMP()),
('portal_proptiger', 'PropTiger', 'https://www.proptiger.com/', 'F', 'manual_only',
 'robots.txt disallows /project/*, /listing/*, /builder/* for all agents. User agreement: "Don''t reproduce, redistribute, or transmit it"; all content incl. data and images is copyright. Manual internal reference only; not displayed publicly.', UTC_TIMESTAMP()),
('portal_99acres', '99acres', 'https://www.99acres.com/', 'F', 'manual_only',
 'robots.txt and terms answer 403 "Access Denied" to a generic client: treated as disallow-all; terms could not be read without bypassing the block. No automation. Manual internal reference only; not displayed publicly.', UTC_TIMESTAMP()),
('portal_housing', 'Housing.com', 'https://housing.com/', 'F', 'manual_only',
 'robots.txt and terms answer 406 "Security Alert" bot wall to a generic client: treated as disallow-all; terms could not be read. No automation. Manual internal reference only; not displayed publicly.', UTC_TIMESTAMP()),
('portal_makaan', 'Makaan', 'https://www.makaan.com/', 'F', 'manual_only',
 'Redirects to housing.com and receives the same 406 bot wall. No automation. Manual internal reference only; not displayed publicly.', UTC_TIMESTAMP()),
('portal_squareyards', 'Square Yards', 'https://www.squareyards.com/', 'F', 'policy_excluded',
 'Terms (/terms) §10(b): "The use of deep-link, robot, spider or other automatic device, program, algorithm or methodology, or any similar or equivalent manual process, to access, acquire, copy or monitor any portion of the Website or its content" is prohibited; §10(a) bars copying any information. Neither automated nor manual capture.', UTC_TIMESTAMP())
ON DUPLICATE KEY UPDATE name = VALUES(name), base_url = VALUES(base_url), access = VALUES(access), notes = VALUES(notes), last_checked_at = VALUES(last_checked_at);

UPDATE source_registry
   SET notes = 'Umbrella row kept for history. Per-portal verdicts (audit 2026-11-17) are in the portal_* rows and docs/MARKET_DATA.md. Licensed feeds (CSV/API under an agreement) are still accepted via /admin/data-imports.',
       last_checked_at = UTC_TIMESTAMP()
 WHERE code = 'listing_portals';
