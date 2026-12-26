-- 020_market_portal_public.sql
-- Owner decision 2026-11-17: Housiey data may be shown publicly, including AUTOMATED reads, as the lowest-ranked
-- public price basis (verified > developer_claim > cited manual > Housiey automated). MPE automated rows stay internal.
-- Portal photos are never shown. See docs/MARKET_DATA.md §4.

ALTER TABLE project_public_price
  MODIFY COLUMN basis ENUM('verified','developer_claim','staff_cited','manual_cited','portal_listed') NOT NULL;

-- Rows already collected from Housiey become public (lib/market/sources.ts automatedPublic also enforces this).
UPDATE market_listings SET display_public = 1 WHERE source_kind = 'automated' AND source_code = 'housiey';

UPDATE source_registry
   SET notes = CONCAT(notes, ' OWNER DECISION 2026-11-17: Housiey facts (manual citations AND automated reads) may be shown publicly, labelled "Housiey, checked <date>" with a link to the page; ranked below verified, developer-published and cited manual prices. No images.'),
       last_checked_at = UTC_TIMESTAMP()
 WHERE code = 'portal_housiey' AND notes NOT LIKE '%OWNER DECISION 2026-11-17%';
