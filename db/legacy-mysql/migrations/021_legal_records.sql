-- 021_legal_records.sql
-- Legal records (Agent E): access audit of 2026-11-17 (docs/LEGAL_RECORDS.md), automated IBBI public lists,
-- review queue for name candidates, manual capture fields, and per-promoter "last checked" rows.
-- Idempotent where MariaDB allows it (IF NOT EXISTS / INSERT … ON DUPLICATE KEY UPDATE).

-- ---------------------------------------------------------------------------
-- Source access, re-verified 2026-11-17 (evidence quoted in docs/LEGAL_RECORDS.md).
-- ---------------------------------------------------------------------------
INSERT INTO source_registry (code, name, base_url, agent, access, notes, last_checked_at) VALUES
('ibbi_public_announcements', 'IBBI public announcements (CIRP, liquidation, voluntary liquidation, pre-pack)', 'https://ibbi.gov.in/public-announcement', 'E', 'automated',
 'robots.txt 404 (no restrictions); no CAPTCHA or login on the list; IBBI Copyright Policy: material "may be reproduced free of charge … source must be prominently acknowledged". Public table crawled at ≥ 3 s/request; matched by exact legal name.', UTC_TIMESTAMP()),
('ibbi_claims', 'IBBI claims list (corporate debtors under CIRP / liquidation, with CIN)', 'https://ibbi.gov.in/claims/claim-process', 'E', 'automated',
 'Same site and terms as ibbi_public_announcements. Each row carries the corporate debtor''s CIN/LLPIN in its link; matched by CIN when we hold one, else exact legal name.', UTC_TIMESTAMP()),
('ibbi_nclt_orders', 'NCLT orders published on the IBBI website', 'https://ibbi.gov.in/orders/nclt', 'E', 'automated',
 'IBBI republishes NCLT orders as a public list (date, subject, remark, PDF). nclt.gov.in itself is CAPTCHA-gated. Only subjects of the form "In the matter of <company> [case]" or "<order type> - <company> [case]" are parsed; "X vs. Y" (personal guarantor) subjects are skipped.', UTC_TIMESTAMP()),
('maharera_tribunal', 'Maharashtra Real Estate Appellate Tribunal orders', 'https://mahareat.maharashtra.gov.in/', 'E', 'manual_only',
 'Re-checked 2026-11-17: mahareat.maharashtra.gov.in is an Angular single-page app (robots.txt path returns the app shell); orders are only reachable through the app''s private endpoints, which we do not reverse-engineer. Staff look up appeals by hand and record them at /admin/legal with the source link.', UTC_TIMESTAMP()),
('indian_kanoon', 'Indian Kanoon (judgments search)', 'https://indiankanoon.org/', 'E', 'licensed_only',
 'Automated use is through the paid API (api.indiankanoon.org, prepaid per request: search INR 0.50, document INR 0.20). Needs an owner-funded key in INDIAN_KANOON_API_TOKEN; no adapter is built until then. Staff may search the website by hand.', UTC_TIMESTAMP())
ON DUPLICATE KEY UPDATE name = VALUES(name), base_url = VALUES(base_url), access = VALUES(access), notes = VALUES(notes), last_checked_at = VALUES(last_checked_at);

UPDATE source_registry SET access = 'manual_only', last_checked_at = UTC_TIMESTAMP(),
  notes = 'Re-checked 2026-11-17: www.maharera.maharashtra.gov.in/robots.txt answers 403 (treated as disallow-all); the site stopped answering after one page; complaint/order search and project pages live in the maharerait JS app with no documented public API. Staff capture complaints/orders by hand at /admin/legal (exact by RERA number).'
 WHERE code = 'maharera_complaints';
UPDATE source_registry SET access = 'blocked_captcha', name = 'NCLT (nclt.gov.in case status and orders)', base_url = 'https://nclt.gov.in/', last_checked_at = UTC_TIMESTAMP(),
  notes = 'Re-checked 2026-11-17: nclt.gov.in/robots.txt answers 403; the order and case-status search requires a CAPTCHA ("Enter Captcha"). IBBI''s public mirror of NCLT orders is automated as ibbi_nclt_orders.'
 WHERE code = 'nclt_ibbi';
UPDATE source_registry SET access = 'blocked_captcha', last_checked_at = UTC_TIMESTAMP(),
  notes = 'Re-checked 2026-11-17: robots.txt 404, but every case-status search needs a Securimage CAPTCHA ("Enter the characters shown in the image"). NJDG (njdg.ecourts.gov.in) shows aggregate statistics only and its case views are CAPTCHA-gated too. Manual capture at /admin/legal.'
 WHERE code = 'ecourts';
UPDATE source_registry SET access = 'blocked_captcha', base_url = 'https://bombayhighcourt.gov.in/', last_checked_at = UTC_TIMESTAMP(),
  notes = 'Re-checked 2026-11-17: bombayhighcourt.gov.in (the .nic.in host no longer answers) renders a CAPTCHA on case-status and order searches. Manual capture at /admin/legal.'
 WHERE code = 'bombay_hc';
UPDATE source_registry SET access = 'manual_only', last_checked_at = UTC_TIMESTAMP(),
  notes = 'Re-checked 2026-11-17: e-Daakhil and CONFONET hosts do not answer; the successor e-Jagriti (e-jagriti.gov.in) and ncdrc.nic.in are JavaScript single-page apps with no documented public API (robots.txt path returns the app shell); data is only reachable through private endpoints, which we do not reverse-engineer. Manual capture at /admin/legal.'
 WHERE code = 'consumer_commission';

-- ---------------------------------------------------------------------------
-- Parsed records from automated public lists (one row per list entry). The match to our promoters is
-- recomputed from these rows; litigation rows point back here.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS legal_source_records (
  id                BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  source_code       VARCHAR(64) NOT NULL,
  record_key        CHAR(40) NOT NULL,                 -- sha1 of the source's stable id (document URL / claim id)
  forum             ENUM('maharera_complaint','maharera_appeal','ecourts_district','high_court','nclt','ibbi','consumer_commission') NOT NULL,
  case_type         VARCHAR(160) NOT NULL,             -- e.g. "CIRP public announcement", "Admission - Final Order"
  case_no           VARCHAR(255) NULL,                 -- only when the record prints one
  subject_name      VARCHAR(400) NOT NULL,             -- corporate debtor as printed
  name_key          VARCHAR(400) NOT NULL,             -- normalisePromoterName(subject_name).key
  cin               VARCHAR(21) NULL,
  applicant         VARCHAR(400) NULL,                 -- organisation applicants only
  record_date       DATE NULL,                         -- announcement / order / latest-claim date
  last_date         DATE NULL,                         -- PA: last date of submission of claims
  status_text       VARCHAR(200) NULL,
  document_url      VARCHAR(1000) NULL,
  list_url          VARCHAR(1000) NOT NULL,
  fetched_at        DATETIME NOT NULL,                 -- UTC
  extraction_method ENUM('html','api','pdf_text','pdf_ocr','manual','import') NOT NULL DEFAULT 'html',
  parser_version    VARCHAR(40) NOT NULL,
  first_seen_at     DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_lsr (source_code, record_key),
  KEY ix_lsr_name (name_key(191)),
  KEY ix_lsr_cin (cin),
  CONSTRAINT fk_lsr_src FOREIGN KEY (source_code) REFERENCES source_registry(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Resumable crawl state per source (page cursor of the current run).
CREATE TABLE IF NOT EXISTS legal_crawl_state (
  source_code     VARCHAR(64) PRIMARY KEY,
  run_started_at  DATETIME NULL,
  next_page       INT UNSIGNED NOT NULL DEFAULT 1,
  total_pages     INT UNSIGNED NULL,
  records_seen    INT UNSIGNED NOT NULL DEFAULT 0,
  completed_at    DATETIME NULL,                        -- last COMPLETE pass (all pages) — the "as of" date
  last_error      VARCHAR(500) NULL,
  CONSTRAINT fk_lcs_src FOREIGN KEY (source_code) REFERENCES source_registry(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Per-promoter screening result per source: "Last checked <date>; sources checked: …".
CREATE TABLE IF NOT EXISTS legal_checks (
  developer_id    BIGINT UNSIGNED NOT NULL,
  source_code     VARCHAR(64) NOT NULL,
  checked_at      DATETIME NOT NULL,                    -- UTC: the source snapshot's completion time
  exact_matches   INT UNSIGNED NOT NULL DEFAULT 0,
  review_matches  INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (developer_id, source_code),
  CONSTRAINT fk_lc_dev FOREIGN KEY (developer_id) REFERENCES developers(id) ON DELETE CASCADE,
  CONSTRAINT fk_lc_src FOREIGN KEY (source_code) REFERENCES source_registry(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ---------------------------------------------------------------------------
-- litigation: provenance and display fields for automated and manual records.
-- ---------------------------------------------------------------------------
ALTER TABLE litigation
  MODIFY COLUMN entry_kind ENUM('csv_import','manual','automated') NULL,
  ADD COLUMN IF NOT EXISTS case_type VARCHAR(160) NULL AFTER case_no,
  ADD COLUMN IF NOT EXISTS order_date DATE NULL AFTER filing_date,
  ADD COLUMN IF NOT EXISTS summary VARCHAR(600) NULL AFTER status,
  ADD COLUMN IF NOT EXISTS source_code VARCHAR(64) NULL AFTER source_url,
  ADD COLUMN IF NOT EXISTS fetched_at DATETIME NULL AFTER source_code,
  ADD COLUMN IF NOT EXISTS extraction_method ENUM('html','api','pdf_text','pdf_ocr','manual','import') NULL AFTER fetched_at,
  ADD COLUMN IF NOT EXISTS legal_record_id BIGINT UNSIGNED NULL AFTER extraction_method,
  ADD COLUMN IF NOT EXISTS match_note VARCHAR(500) NULL AFTER match_confidence;

ALTER TABLE litigation
  ADD UNIQUE KEY IF NOT EXISTS uq_lit_record_dev (legal_record_id, developer_id),
  ADD KEY IF NOT EXISTS ix_lit_review (review_status, source_code);
