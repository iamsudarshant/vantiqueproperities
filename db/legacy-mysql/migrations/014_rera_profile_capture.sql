-- 014_rera_profile_capture.sql
-- Agents A/B of prompt/rera_enrichment_multi_agent_prompt.md (manual capture of MahaRERA project pages + documents).
--  * A `sources` row for MahaRERA page values (field_provenance.source_id is NOT NULL).
--  * Completion dates as shown on the MahaRERA page (compared against the AskRera registry snapshot in rera_registrations;
--    MahaRERA wins, differences go to conflict_log).
--  * OCR bookkeeping for uploaded PDFs without a text layer (no OCR engine is installed).

INSERT IGNORE INTO sources (code, name, kind, url, licence, attribution, default_confidence, notes) VALUES
('maharera_portal',
 'MahaRERA project page (manual capture)',
 'registry',
 'https://maharerait.maharashtra.gov.in/',
 NULL,
 'Maharashtra Real Estate Regulatory Authority (MahaRERA)',
 'verified',
 'Values captured by an editor from the official MahaRERA project page or its uploaded documents. No automated extraction: no public API, robots.txt 403, no CAPTCHA bypass (source_registry.maharera_portal = manual_only).');

ALTER TABLE rera_project_details
  ADD COLUMN original_completion DATE NULL AFTER last_rera_update,
  ADD COLUMN revised_completion  DATE NULL AFTER original_completion,
  ADD CONSTRAINT chk_rpd_completion CHECK (original_completion IS NULL OR revised_completion IS NULL OR revised_completion >= original_completion);

ALTER TABLE rera_documents
  ADD COLUMN page_count SMALLINT NULL AFTER bytes,
  ADD COLUMN ocr_status ENUM('not_needed','needed','done') NULL AFTER text_method;
