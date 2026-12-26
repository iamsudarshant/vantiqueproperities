# Due-diligence platform: requirements specification

**Status:** approved by the owner on 2026-11-18. Requirements_Analyst deliverable.

## 1. Current state (assessment)

**Stack:**
- Next.js 16 App Router, React 19, TS, Tailwind 4.
- MariaDB 10.4 (`vpapp_mmr`), MapLibre.
- Scripts run via `tsx`.
- Vitest, Playwright and axe for tests.
- `sharp` and `unpdf` are installed. No OCR engine is installed. The Anthropic key is on hold.

**Data:**
- 22,674 projects, of which 901 are pinned.
- Existing RERA profile tables are already a good fit, but are nearly empty because the MahaRERA portal is CAPTCHA/403-blocked for automation:
  - migration 011: `rera_project_details`, `rera_buildings`, `rera_unit_types`, `rera_parking`, `directors`, `promoter_directors`, `promoter_charges`, `litigation`, `rera_documents`, `raw_evidence`, `conflict_log`, `record_history`, `field_provenance`
  - 021: `legal_records`
  - 016: `media_assets`

**`/projects` folder** (`VPapp/projects/`): 90 PNG files, all full-page screenshots of the MahaRERA public project view captured by the owner.
- Each is 1463 px wide and 5–7.4k px tall.
- One pair is byte-identical (6369).
- Three pairs are separate captures of the same page: 35069, 36232, 44420. They must be compared field by field.
- There are no PDFs or Office files today, but the scanner must still support them.

**Other existing pieces:**
- Admin bulk actions, the job runner (`admin_jobs`), table filters.
- Legal matching against IBBI, with manual review for fuzzy matches.
- Source access gating in `source_registry`.

## 2. Data layers (provenance)

| Layer | Storage | Rule |
|---|---|---|
| L1: original file evidence | `source_files` (inventory + sha256), `file_extractions` (one row per file × engine run, raw JSON/OCR text), `extracted_fields` (verbatim value, normalized value, file id, tile/page, engine, confidence) | Append-only, never overwritten. A re-scan with the same sha256 and engine version is a no-op. |
| L2: external research | existing `legal_records`, `promoter_charges`, `location_candidates`, `research_findings` (new: source URL, fetched_at, finding type, allegation/pending/established) | Always carries a source URL and date. |
| L3: verified values | existing `rera_*` tables, `projects`, `field_provenance` | Written only by the merge step. Uses `conflict_log` when sources disagree, and never downgrades a verified value. |

## 3. Pipeline (10 stages, each recorded as a job with % progress)

1. **Discovery.** Recursive walk of `projects/`. Classify by extension, then by content (MahaRERA page detector on OCR text). Archives are listed but never executed.
2. **Image analysis.**
   - Tile at full resolution: 1100 px tiles with 120 px overlap.
   - Engines: `claude-session` (one-time vision transcription for this 90-file batch), `tesseract` (tesseract.js, offline, default for rescans) and `claude-vision` (when the API key is set; it also cross-checks tesseract output).
   - Output follows `data/projects-extract/SCHEMA.md`.
3. **Document analysis.** PDF via `unpdf` (scanned pages go to OCR), XLSX/CSV via `csv-parse` or a sheet reader, DOCX via mammoth. Each extracted field keeps its page number.
4. **Consolidation.**
   - Group by the MahaRERA registration number. That is the only join key; the project name alone is never enough.
   - Link to `projects` by `rera_id`. Unknown registrations become new project candidates for admin review; they are not auto-published.
5. **Discrepancies.**
   - Field-level diff across captures and sources, written to `conflict_log`.
   - Duplicates are flagged by sha256.
   - Missing required fields are listed.
6. **External research.** Automated sources only, per `source_registry`:
   - IBBI (insolvency): existing legal matcher.
   - OSM/Nominatim (address and coords): cross-check the screenshot lat/long.
   - Manual-only checklist items for the admin: MCA charges and directors (captcha), eCourts / Bombay HC / NCLT (captcha), MahaRERA complaint orders, IGR encumbrance.
   - Nothing is bypassed.
7. **Verification.**
   - Compare L1 fields across captures and engines.
   - Coordinates: the screenshot value must fall inside MMR and within 2 km of the village/pincode centroid. A value of 0,0 or outside MMR is invalid.
8. **Application update.**
   - Merge into `rera_*`, `projects`, `directors` and `promoter_directors`. Write `field_provenance` with `source_type='project_file'`, the file id and the tile.
   - Every change is written to the audit log.
   - Screenshot coordinates are applied as a location candidate (source `maharera_screenshot`, score 0.9 when the check passes).
9. **Risk assessment.** See §4.
10. **Report.** Stored in `risk_assessments`. The verdict is shown to signed-in admins and agents only.

## 4. Risk engine (transparent and deterministic)

Each category scores 0–100, where higher means riskier. Each category also has a coverage figure (0–1): known signals divided by expected signals. **An unknown category scores 50, never 0.**

| Category | Weight | Signals (examples) |
|---|---:|---|
| Land & title | 20% | landowner type (promoter vs third-party landowner / JDA); Legal Title Report present; CTS/survey present; conveyance status; cross-file ownership conflicts |
| Legal & litigation | 20% | litigation declared; MahaRERA complaints (count, open); appeals; accepted `legal_records` (NCLT/IBBI) for the promoter; unresolved conflicts |
| Promoter financial health | 15% | IBBI insolvency (CIRP admitted is a deal-breaker); liquidation; charges; other promoter projects lapsed |
| Regulatory approvals | 15% | CC/NA rows present; layout/building plan approval docs; registration status lapsed/revoked; extension count |
| Construction & possession | 10% | delay in months between original and revised completion; revised date passed while not completed |
| Financial encumbrances | 10% | encumbrance declared "Yes"; registered charges on the project company |
| Building / unit / parking | 5% | buildings, unit table and parking table present; zero parking for >20 units; unit totals consistent across captures |
| Location & environment | 5% | verified coordinates; CRZ/flood layers when available (unknown otherwise) |

**Score bands:**

| Score | Band |
|---|---|
| 0–19 | Low |
| 20–39 | Moderate |
| 40–59 | High |
| 60–79 | Very High |
| 80–100 | Critical |

**Coverage score** = weighted mean of category coverage, shown separately.

**Verdict (team-only):**
- A deal-breaker → **DO NOT BUY**. Deal-breakers are:
  - promoter CIRP or liquidation;
  - registration revoked;
  - encumbrance declared "Yes" with no detail;
  - established adverse court finding.
- A critical legal finding that is not yet reviewed → **HOLD** at best.
- Otherwise:

| Score | Coverage | Verdict |
|---|---|---|
| < 20 | ≥ 0.7 | BUY |
| < 40 | ≥ 0.5 | BUY WITH CAUTION |
| < 60, or any score with coverage < 0.5 | — | HOLD |
| ≥ 60 | — | DO NOT BUY |

Every verdict lists: positives, critical issues, ranked risks, missing documents, financial risks, legal risks, buyer actions and deal-breakers. Each item cites its file and tile or its source URL.

**Public pages** show: the risk band per category, coverage, and cited findings. They never show buy/don't-buy wording.

## 5. UI

**Design:** "Warm editorial".
- Ivory/stone surfaces, ink-navy text, muted brass accent.
- Playfair Display for headings, Inter for body text and data, with tabular figures in data tables.
- Tokens in `globals.css` and `design-system/mmr-property-map/MASTER.md`.
- WCAG AA contrast, focus rings, reduced motion, 375 px width support.

**Project page** is restructured into these modules, using sticky section navigation:
1. Overview
2. Source files & image analysis
3. Land & ownership (sqm and sqft = sqm × 10.7639104167, 2 dp, original value kept)
4. Address & map
5. Promoter & directors
6. Building & construction
7. Apartments & units
8. Parking
9. Approvals
10. Technical documents
11. Complaints & MahaRERA orders
12. Appeals & tribunal
13. Legal & court records
14. Insolvency & financial risk
15. Financial encumbrances
16. Location intelligence
17. Risk assessment
18. Buyer due diligence
19. Final recommendation (team-only)
20. Sources & audit history

Modules with no data show "Not available in source files". They are never hidden silently and never treated as low risk.

**Admin → Source files** shows:
- Counters: total, images, documents, processed, failed, manual verification, duplicates, conflicts.
- A per-file table: name, type, path, status, related project, verification, processed at.
- A viewer: the original image next to the extracted fields and OCR text.
- Actions: rescan, reprocess failed, reprocess selected, review discrepancies, verify fields, apply to project.
- All actions use the existing job runner and bulk bar. Rescans are idempotent.

## 6. Rules (binding)

- Never guess unreadable values; mark them for manual verification.
- Never merge records across different registration numbers.
- Never overwrite originals or L1 rows.
- Keep both conflicting values.
- Cite every legal or financial finding.
- Fuzzy legal matches and critical findings require manual review.
- Keep all existing features working.
