# Quality and reconciliation (Agent Q)

Agent Q of [prompt/rera_enrichment_multi_agent_prompt.md](../prompt/rera_enrichment_multi_agent_prompt.md) (Phase 6). It works only on rows already in the database and makes no network requests (`source_registry.internal_qa`).

| What | Where |
|---|---|
| Validation rules (pure) | `apps/web/src/lib/quality/rules.ts` |
| Completeness score (pure) | `apps/web/src/lib/quality/score.ts` |
| Batched loader, evaluation, `project_quality` upsert | `apps/web/src/lib/quality/load.ts` |
| MahaRERA-wins conflict resolution | `apps/web/src/lib/quality/reconcile.ts` |
| Report and audit helpers | `apps/web/src/lib/quality/report.ts`, `audit.ts` |
| Plain-language labels | `apps/web/src/lib/quality/labels.ts` |
| Public read model | `apps/web/src/lib/profile.ts` |
| Public UI sections | `apps/web/src/components/profile/*` |

## Commands

Run from `apps/web`.

| Command | Does |
|---|---|
| `npm run quality:score` | Scores every RERA registration in batches of 500 (about 8 s for 22,674), writes `project_quality`, then resolves open `conflict_log` rows. Options: `--batch N`, `--rera P5… [--rera …]` (prints the breakdown), `--dry-run`, `--no-reconcile`. |
| `npm run quality:report` | Writes `data/pipeline/reports/quality_report.md` and `below_60.csv`. Run after `quality:score`. Option: `--out <dir>`. |
| `npm run quality:audit-sample` | Writes a 1% random sample to `data/pipeline/reports/audit/audit_sample_<date>_seed<seed>.csv`. Options: `--rate 0.02`, `--seed 42`, `--out <dir>`. The same seed always produces the same sample. |

Tests: `npx vitest run src/lib/quality`. The integration test runs only when `QUALITY_TEST_DATABASE_URL` is set, for example `mysql://root@127.0.0.1:3306/vpapp_quality_test`. The database name must end in `_test`; it is dropped and recreated.

## Validation rules

Each rule returns issues of the form `{ rule, severity, message, fields }`. A rule without enough data is skipped and not counted as "evaluated".

| Rule | Check | Severity |
|---|---|---|
| `unit_totals_match` | Sum of unit-type totals = sum of building totals = registry project total. Also checked per building when unit types name their building. A building total is `total_units`, or residential + non-residential. | error. Warning when the unit types match the residential units only; non-residential units have no unit-type row. |
| `booked_le_total` | Booked ≤ total for every unit type; no negative counts. | error |
| `completion_order` | Revised completion ≥ original. Uses the MahaRERA page dates (`rera_project_details`, migration 014) when captured, else the AskRera snapshot. | error |
| `carpet_area_range` | Residential carpet area is 10–500 sq m. Applies to residential and mixed projects only. Rows labelled shop, office, garage, etc. are exempt. | warning |
| `coords_in_maharashtra` | Coordinates as filed, and the project's reviewed map point, fall inside Maharashtra. Says so when latitude and longitude look swapped. | error |
| `completed_has_oc` | A `completed` project has an `oc` document or a building whose OC status reads issued or obtained (not "applied" or "pending"). | warning |

The Maharashtra check uses a bounding box (15.5–22.1 N, 72.5–80.95 E), not the state polygon. It catches zeroes, swapped coordinates and out-of-state points, but not points just over a border.

## Completeness score (0–100)

The score shows how much of the target profile we hold. It is not a rating of the project or the developer. The weights follow the spec.

| Component | Weight | What counts |
|---|---:|---|
| Core RERA | 40 | 24 fields, equal weight (1.67 points each). **AskRera registry (11):** registered name, promoter name, project type, status (not `unknown`), district, taluka, pincode, registration date, original completion, revised completion, total units. **`rera_project_details` + buildings (13):** planning authority, land area, sanctioned built-up area, site address, village, CTS/survey number, all four boundaries, latitude/longitude as filed, extension count, litigation declaration, financial-encumbrance declaration, last MahaRERA update, and at least one `rera_buildings` row. A `false` declaration counts as filled. |
| Unit types | 15 | At least one `rera_unit_types` row: 6. Then the share of rows with a carpet area, a total and a booked count: 3 each. |
| Promoter + MCA | 15 | Promoter linked (`promoter_projects` or the registry's `developer_id`): 3. Promoter type: 2. Company registry: 10, split CIN/LLPIN 3, company status 2, incorporation date 1, registered address 1, at least one current director 3. When the registry does not apply (individual, partnership, proprietorship, trust, society, government, or `registry_status = not_applicable`), the 10 registry points are awarded in full. |
| Litigation | 10 | MahaRERA complaints screened: 4. Each court source (eCourts, Bombay High Court, NCLT/IBBI, consumer commissions) screened: 1.5. **Screened** means a `pipeline_jobs` row for agent E with status `done`, `partial` or `not_found` exists for the RERA ID or its promoter, or a `litigation` row exists from that forum. Zero hits still counts. `blocked_*` does not count. |
| Images + logo | 10 | At least one project image or plan that is public, or official (`official_regulatory` / `official_builder`, even while awaiting display approval): 4. A primary elevation: 2. A promoter or group logo with the same rights rule: 4. Third-party reference images never count. |
| Market + location | 10 | A `market_listings` row from a licensed feed or manual entry: 5. At least one `location_context` row: 3. A rail or metro station among them: 2. |

The total is rounded to an integer. `project_quality.components_json` stores `{key, label, weight, earned, missing[]}` per component. `issues_json` stores `{issues[], evaluated[]}`. The public page recomputes the score live from current data, so it is never stale. The stored rows feed the report.

**A project with only AskRera registry data scores 15–23** (15 when the unit count and promoter are missing from the filing), or up to 33 when its promoter is a type the company registry does not apply to. That is the honest state of most projects today.

## Conflicts: MahaRERA wins

`quality:score` resolves every `conflict_log` row with `resolution IS NULL`:
- **MahaRERA against a non-MahaRERA source:** `maharera_wins`.
- **MahaRERA portal against the AskRera snapshot:** `maharera_wins`. The portal value is the regulated one.
- **Anything else** (two portals, two MahaRERA sources of equal rank, unknown sources): `manual`, left for an editor.

Rows that already have a resolution are never changed. Agent Q only records the decision. The capture agents keep the MahaRERA value in the data tables.

## Report

`quality_report.md` contains:
- a summary;
- fill rates by field and source (registry, regulatory details, child tables, unit-type rows, promoters, media);
- sources with job counts by status;
- blocked and manual-queue counts from `pipeline_jobs`;
- the top 20 conflict groups;
- the score distribution and component averages;
- the most frequently missing items;
- validation-rule counts;
- projects below 60 with their reasons;
- the audit result;
- the Phase 6 exit criteria.

`below_60.csv` lists every project below 60 with its reasons. The reasons are the components that are not at full marks, so no project is below 60 without a documented reason.

## Audit (1% sample)

1. Run `npm run quality:audit-sample`. You get one CSV row per field: registry fields, regulatory-detail fields when captured, and section totals (buildings, unit-type totals, parking, document count).
2. An auditor opens the live MahaRERA page for each RERA ID and fills in `auditor_verdict`:
   - `correct`
   - `incorrect`
   - `missing_on_source`
   - `unverifiable`

   They also fill `auditor_value`, `auditor_notes`, `audited_by` and `audited_on`.
3. Save the file back into `data/pipeline/reports/audit/` and run `npm run quality:report`.

Accuracy is correct ÷ (correct + incorrect + missing_on_source). Blank and `unverifiable` rows are excluded. The target is at least 98%. Cells that start with `=`, `+`, `-` or `@` are prefixed with `'` so spreadsheets do not run them as formulas.

## Public profile (read model and UI)

`getProjectProfile(reraIds | projectId)` and `getPromoterProfile(developerId)` in `lib/profile.ts`. The safety rules are enforced in SQL, not in the UI:
- **Documents:** metadata only. `text_extracted` and `stored_path` are never selected. Staff (editor or admin) see "Stored copy (staff)"; the public sees the official link or "No public link".
- **Litigation:** only `review_status = 'accepted'`, or `match_confidence ≥ 0.7` and not rejected. Party names are not exposed. Each row shows "match confidence X; verify with the court record".
- **Screening state:**
  - Cases found: the cases are listed.
  - Screened, no cases: "No cases found in screened sources (as of date)". The date is the newest finished screening job.
  - Not screened: "Not yet screened".
- **Market listings:** `licensed_feed` and `manual` only.
- **Assets:** `is_public = 1` only.
- **Directors:** name, DIN and designation, current appointments only.
- **Group evidence:** summarised in words, such as "Shared director: name (DIN)" or "Same registered address: …". PAN values are never printed.
- **Provenance:** every section has a line giving source name, fetch date and confidence. It comes from the newest `field_provenance` row for that section; row-level ids look like `<RERA ID>:<key>`. Without one, it comes from the newest finished `pipeline_jobs` row of the section's agent, or the line says the date was not recorded.
- **Failures:** each section query is isolated. A failure, such as schema drift while migrations are in flight, empties that section and is logged; the page still renders.

The project page shows these sections, each only when it has data:
- Regulatory details
- Buildings & units, with an inventory bar that also prints "N% booked" as text
- Parking
- Construction progress (QPR), with the latest quarter marked "Latest"
- Documents
- Professionals & agents

Two sections are always shown, because an honest empty state helps:
- Legal & disputes
- Data completeness

The developer page adds a "Company registry" section:
- CIN/LLPIN, status, incorporation date and registered address;
- the website, as an external link with `rel="noopener nofollow"`;
- directors;
- the builder group, its linking evidence and the other entities in it;
- the logo, when public;
- registry notes from `risk_flags`, phrased neutrally with their source.

Every table has a `<caption>` and `scope` headers. Wide tables scroll inside a focusable, labelled group (axe `scrollable-region-focusable`). No section adds a landmark named "Media".

## Limitations

- Most projects have only AskRera registry data. MahaRERA page capture is manual (no public API, robots.txt 403, no CAPTCHA bypass). MCA, courts and IGR are CAPTCHA- or licence-gated. Portals are policy-excluded except through licensed feeds. Scores will stay low until those sources are filled.
- A screening job is assumed to use `entity_type = 'promoter'` with `entity_id = developers.id`, as in `lib/pipeline/agent.ts`.
- The completeness score counts official images awaiting display approval as collected, even though the public page does not show them yet.
- The Maharashtra check is a bounding box, not the state boundary.
