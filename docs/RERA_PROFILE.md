# RERA project profile: capture and documents (Agents A and B)

This covers Agents A (RERA core) and B (RERA documents) of `prompt/rera_enrichment_multi_agent_prompt.md`, as built in this app.

## Why capture is manual

MahaRERA project details are served by the `maharerait.maharashtra.gov.in` single-page app:

- every URL returns the same JS shell;
- there is no documented public API;
- `maharera.maharashtra.gov.in/robots.txt` returns 403;
- public search did not return project data by RERA number.

Spec rules 5–6 forbid CAPTCHA bypass and getting around access controls, and our policy forbids reverse-engineering private endpoints. So `source_registry.maharera_portal` = **manual_only**, and the adapter never makes a request. Editors open the official page and copy values into `/admin/rera/{RERA ID}`. Every section requires a source note.

## Data model (migrations 011 and 014)

| Spec table | Our table | Notes |
|---|---|---|
| project (regulatory fields) | `rera_project_details` | 014 adds `original_completion` and `revised_completion`, with CHECK revised ≥ original. |
| building | `rera_buildings` | Unique on (rera_id, building_name, wing). |
| unit_type | `rera_unit_types` | `carpet_area_sqft` = ROUND(sqm × 10.7639, 2) and `available_units` are generated columns. |
| parking | `rera_parking` | |
| professional / agent | `rera_professionals` / `rera_agents` | |
| promoter link | `promoter_projects` | Only the link. Promoter and director data belong to Agents C/D. |
| document | `rera_documents` | 014 adds `page_count` and `ocr_status` (`not_needed` / `needed` / `done`). |
| qpr | `qpr` | `quarter` = `YYYY-Qn`, calendar quarter. |
| asset (plans) | `media_assets` + `project_media` | Role `layout_plan`. |
| (provenance) | `field_provenance` | `source_name`, `source_ref`, `confidence_score`, `extraction_method`, `retrieved_at`. |
| (history) | `record_history` | |
| (conflicts) | `conflict_log` | |

Migration 014 also adds a `sources` row `maharera_portal` (kind `registry`), because `field_provenance.source_id` is NOT NULL.

**Entity ids** in provenance and history:

- details: `rera_project_details` / `{rera_id}`;
- row tables: `{table}` / `{rera_id}:{row id}`;
- QPR: `qpr` / `{rera_id}:{quarter}`;
- documents: `rera_documents` / `{rera_id}:{doc id}`.

A removed row is recorded in history with field `_row`.

**Time zone.** All DATETIME columns are UTC, as everywhere else in the app (`retrieved_at` = `UTC_TIMESTAMP()`). The spec's IST `fetched_at` is produced on output:

- `toIstIso()` in hand-off records;
- IST display in the admin UI.

Storing IST in one column and UTC in the rest would make timestamps impossible to compare.

## Core service: `apps/web/src/lib/rera-profile/core.ts`

| Function | Notes |
|---|---|
| `upsertDetails(reraId, input, meta)` | `undefined` = leave as is, `null` = clear. |
| `upsertBuildings`, `upsertUnitTypes`, `upsertParking`, `upsertProfessionals`, `upsertAgents` | Signature `(reraId, rows, meta, { replace })`. `replace: true` (UI default): the submitted list is the whole table, and missing rows are deleted with history. `replace: false`: add or update only. Rows match by `id`, else by natural key, so a re-run is idempotent. |
| `linkPromoter(reraId, expectedLegalName, meta)` | Links `rera_registrations.developer_id` only when the legal name matches. Otherwise it logs a `manual` conflict. |
| `getReraProfile`, `profileIssues`, `searchRegistrations`, `manualQueue` | Reads used by the admin UI. |

Every write runs in one transaction and does the following:

1. Locks the registration row.
2. Validates (`validate.ts`). Errors block the save; warnings are returned.
3. Writes the old value to `record_history` before each change.
4. Records `field_provenance`:
   - `source_name`: default `MahaRERA project page`;
   - `source_ref`: the page URL, or else the editor's note;
   - `confidence_score`: 0.9, or 0.7 when "unsure";
   - `extraction_method`: `manual`;
   - `confidence`: `verified` when the score is ≥ 0.9.
   Re-saving an unchanged value from the same source only refreshes `retrieved_at`.
5. Applies **MahaRERA wins**:
   - a captured value overrides a value whose current provenance is another source, logged in `conflict_log` with resolution `maharera_wins`;
   - disagreements with the AskRera registry snapshot are logged and never edited: `original_completion`, `proposed_completion` vs the revised completion, and `total_units` vs the sum of building totals.
6. Writes `audit_log` (`rera.capture_*`, `rera.link_promoter`, `rera.index_document`, `rera.upload_document`, `rera.remove_document`).
7. Sends coordinates to **Location review**. They are never written to `projects.lat`/`lng`. Instead a `location_candidates` row is created with method `admin` and `source_ref` = `MahaRERA page {rera} (lat, lng)` (or a supplied ref). This is skipped outside the MMR map box.

**Validation** (`validate.ts`, pure and unit-tested):

**Errors** (block the save):
- booked ≤ total;
- revised completion ≥ original, also checked against the stored record;
- coordinates inside Maharashtra (lat 15.5–22.1, long 72.5–80.95, the same box as the DB CHECK), plus a hint about swapped values;
- lat and long given together;
- IFSC format;
- non-negative integers.

**Warnings** (saved alongside):
- residential carpet area outside 10–500 sq m;
- habitable floors > sanctioned floors;
- residential + non-residential ≠ total;
- two-wheeler + four-wheeler > parking total;
- unit-type totals ≠ building totals ≠ registry total;
- agent number not in the `A5…` format.

## Documents: `apps/web/src/lib/rera-profile/documents.ts`

`uploadDocument(reraId, buffer, { category, docName, uploadedOn, sourceUrl, sourceNote, userId })`:

1. Checks size ≤ 25 MB and that the file starts with `%PDF-` (`pdf.ts`).
2. Dedupes on sha256 per project. The same file returns `duplicate: true`.
3. Extracts text with **unpdf**. Below 25 non-space characters per page means no text layer: `text_method='none'` and `ocr_status='needed'`. **No OCR engine is installed.**
4. Stores the file with `putFile` at `raw/maharera_documents/{rera_id}/{YYYYMMDDTHHMMSS}IST_{sha16}.pdf` (spec rule 8) and adds a `raw_evidence` row.
5. Fills a matching index-only row (same category and name) instead of adding a duplicate.
6. **QPR / Form 1–3:** `parseQpr(text)` (`qpr.ts`, pure) extracts quarter, % completion, units booked and funds utilised **only when clearly labelled**. Missing, ambiguous, conflicting or out-of-range values give `null` with a note. FY-style quarters ("Q3 FY26") are not converted. A `qpr` row is written only when there is a quarter plus at least one value. Its provenance has `extraction_method='pdf_text'`, confidence 0.8, and source "MahaRERA QPR document (text parser)". Existing values are overwritten with history, never cleared.
7. **Layout and sanctioned plans** are added to `media_assets` with:
   - `kind='brochure_pdf'`, `asset_type='layout_plan'`;
   - `rights='official_regulatory'`, `display_approved=0`, so the generated `is_public` is 0 until an editor approves display;
   - a link in `project_media` with role `layout_plan`.
   **Page rasterising is not done:** unpdf's `renderPageAsImage` needs `@napi-rs/canvas`, which is not installed.

Two more functions:

- `indexDocument(...)` records a listed document without a file (Agent A's "index only").
- `removeDocument(...)` deletes the row and keeps the stored file and its `raw_evidence` row. It requires a reason.

## Adapter: `apps/web/src/lib/rera-profile/adapter.ts`

`docs/PIPELINE.md` did not exist when this was written, so the adapter is a plain function that returns the spec's hand-off contract:

```ts
const r = await mahareraPortalAdapter().run("P51800046272");
// { task_id: "phase1:P51800046272:maharera_portal", status: "blocked_auth", error_code: "NO_PUBLIC_API", records: {}, notes: "... /admin/rera/P51800046272" }
```

The orchestrator should record that as `pipeline_jobs.status='blocked_auth'` (or `manual_queue`). `/admin/rera` lists such jobs as the **Manual queue** until details are captured.

### If MahaRERA publishes an official bulk release or API

1. Confirm the licence and terms allow automated use, then set `source_registry.maharera_portal.access = 'automated'` (or add a new code, e.g. `maharera_official_release`).
2. Implement `OfficialReleaseReader`: `{ sourceName, get(reraId) → OfficialProjectRecord | null }`. Map the release's fields onto `DetailsInput`, `BuildingInput[]`, and so on, which use the same column names as the tables. Store the raw file under `raw/maharera_official/{rera}/{ts}.json` and return its path.
3. Call `mahareraPortalAdapter(reader).run(reraId)`. The result's records carry `_provenance` with `extraction_method: 'api'`, the release URL and an IST `fetched_at`. To persist, call the `core.ts` upserts with:
   - `{ sourceName: reader.sourceName, sourceUrl, extractionMethod: 'api', confidence: 0.95, userId: null }`;
   - `{ replace: true }` for row tables, since the release is the full list.

   History, conflicts (MahaRERA wins) and audit then work unchanged.
4. Use `last_rera_update` for incremental refreshes (spec Phase 7).

## Admin UI

| Page | What it does |
|---|---|
| `/admin/rera` | Search by RERA ID or name; an exact ID opens the page directly. Lists recently captured projects and the manual queue. |
| `/admin/rera/[reraId]` | Capture page (see below). |

Both pages use `requireRole('editor')`. The server actions in `app/admin/rera/actions.ts` use `assertRole('editor')`.

The capture page has these parts:

- **Registry comparison:** the AskRera snapshot next to the MahaRERA capture, with Match / Differs badges.
- **Portal link:** a link to the official portal. The editor opens it manually and searches the ID.
- **Data checks:** all validation warnings.
- **Editors for each section:** project details, buildings, unit types (inline add/remove rows, live sq ft and available units), parking, professionals and agents. Each section has a required source note, an optional official URL and a confidence level, and shows "last captured from … on … IST".
- **Documents:** upload or index-only; text and OCR status; the parsed QPR table.
- **Conflicts and history.**

## Pilot reference (P51800046272, Sushanku Avenue 36)

Run `npm run rera:seed-reference`. It is idempotent.

It writes exactly the spec's "Reference check" values:

- land 1487.32 sq m;
- sanctioned built-up 12669.55 sq m;
- CTS 268A/1;
- lat/long 19.1602527, 72.8400458;
- litigation declared No; encumbrance Yes;
- completion 2025-12-31 → 2026-11-30;
- 1 building `Building 1 (name not captured)`: 23 sanctioned / 22 habitable floors, 273 + 4 = 277 units, CC up to 22nd floor;
- parking: one row, "Closed / covered", four-wheeler 51, total 204.

It also writes:

- the promoter link to SUSHANKU REALTY PRIVATE LIMITED;
- an index-only encumbrance document "Secured loan document" uploaded 2025-10-17.

Provenance for every value:

- `source_name` = "Owner-supplied reference (MahaRERA page values, prompt/rera_enrichment_multi_agent_prompt.md)";
- `manual`, confidence 0.95.

Location goes to a `location_candidates` row (method `admin`, score 0.95, `source_ref` "MahaRERA page (owner-supplied reference)"). `projects.lat`/`lng` are not touched.

Deliberately not stored:

- the building name, which is unknown;
- the extension count, which is not stated;
- directors and promoter type (Agents C/D).

**Interpretation choice:** "51 closed/covered four-wheeler, 204 total" is stored as one parking row exactly as worded. Whether 204 covers all parking types is not stated, so it was not split.

## Tests

```bash
cd apps/web
npx vitest run src/lib/rera-profile          # unit: validate, qpr (synthetic fixtures), adapter
RERA_TEST_DATABASE_URL=mysql://root@127.0.0.1:3306/vpapp_rera_test npx vitest run src/lib/rera-profile
```

The integration suite drops and recreates the `_test` DB, then:

1. checks the seed against the spec's literal reference values, and that a re-run adds no history;
2. checks MahaRERA-wins conflicts, history and audit;
3. checks registry-snapshot conflicts;
4. checks that validation blocks bad input;
5. checks unit-type sq ft, available units, and row removal with history;
6. runs the documents flow on generated PDFs: magic bytes, text, QPR, dedupe, OCR-needed, plan asset, and index-row fill.

## Limitations

- No automated MahaRERA extraction, by policy. Throughput is limited by editor time.
- No OCR: scanned PDFs are flagged `ocr_status='needed'`.
- No rasterising of plan pages (no canvas library).
- The QPR parser is tested only on synthetic text. Real filings vary, so expect `null` plus notes rather than wrong values, and widen the patterns as real examples are seen.
- `next.config.ts` has `serverActions.bodySizeLimit = "25mb"`. A 25 MB PDF plus multipart overhead slightly exceeds this. Raise it to `"26mb"` if editors hit the limit.
- In local storage mode, uploaded PDFs sit under `public/uploads/raw/...` with unguessable sha-based names, the same as the existing media. Use S3 storage in production.
