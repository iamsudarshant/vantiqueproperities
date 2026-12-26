# Legal records: MahaRERA complaints, courts, NCLT and IBBI

Owner request (2026-11-17): check MahaRERA complaints and court records for every listed project (22,674 registrations, 13,965 promoter rows, 13,639 legal entities; see [ENTITIES.md](ENTITIES.md)).

This page records:
- the access audit of every candidate source;
- what is automated and what is captured by hand;
- how records are matched to promoters and shown publicly;
- the run results and the spot-check.

The binding rules are the project's own ([DATA_SOURCES_POLICY.md](DATA_SOURCES_POLICY.md)):
- Respect robots.txt and terms.
- Never bypass a CAPTCHA, login or paywall, and never reverse-engineer private APIs.
- Never invent records.
- Every record carries its source URL, fetch date, confidence and extraction method.
- Verified data is never overwritten by lower-confidence data.
- Use a generic User-Agent.

## 1. Access audit (re-verified 2026-11-17)

Every check used the generic User-Agent `MMR-Property-Map/0.1 (open-data research)`, one request at a time, at least 3 s apart.

A robots.txt answer of 401 or 403 is treated as **disallow all** (the pipeline's rule in `src/lib/pipeline/limiter.ts`). A 404 means no restrictions.

| Source | robots.txt | Terms | CAPTCHA / login | Public bulk list or API | `source_registry` |
|---|---|---|---|---|---|
| **IBBI public announcements** `ibbi.gov.in/public-announcement` | 404 (no robots file) | Website Policy → Copyright Policy: *"Material featured on this site may be reproduced free of charge in any format or media without requiring specific permission … not being used in a derogatory manner or in a misleading context. Where the material is being published or issued to others, the source must be prominently acknowledged."* The Terms of Use contain no restriction on automated access. | None on the list. A name filter (`?title=`) and paging (`?limit=100&page=N`) are plain GET links | Public HTML table, 151 pages of 100 (CIRP, liquidation, voluntary liquidation, pre-pack) | `ibbi_public_announcements` **automated** |
| **IBBI claims list** `ibbi.gov.in/claims/claim-process` | same host | same | None | Public table, 80 pages of 100. Each debtor link carries its **CIN/LLPIN** (`/claims/version-details/<CIN>`) | `ibbi_claims` **automated** |
| **NCLT orders on IBBI** `ibbi.gov.in/orders/nclt` | same host | same | None | Public table, 323 pages of 100: order date, subject ("In the matter of X [case no.]"), PDF and remark | `ibbi_nclt_orders` **automated** |
| **NCLT** `nclt.gov.in` | **403** (disallow all) | – | Order-date and case-status search show *"Enter Captcha"* (`captcha_input`, `refresh_captcha.png`) | None | `nclt_ibbi` **blocked_captcha** |
| **MahaRERA** `www.maharera.maharashtra.gov.in` (complaints project-wise and promoter-wise, orders and judgements, Roznama, cause lists, deregistered, revoked and lapsed lists, warrants) | **403** (also with curl's default UA) | Terms & Conditions: *"by accessing this website, you unconditionally accept to be legally bound by the terms and conditions"*. No explicit automation clause, but robots.txt is 403 | The home page answered once. Every following request (terms, copyright, the list pages) **timed out**: the site throttles or drops automated clients | Pages exist (`/project-complaint-report`, `/promoter-complaint-report`, `/orders-judgements`, `/list_of_projects_deregistered`, `/projects-registration-revoked-initio-void`, `/due-lapse-completion-date`) but may not be crawled | `maharera_complaints` **manual_only** |
| **MahaRERA project portal** `maharerait.maharashtra.gov.in` | Returns the JS app shell (no robots file) | – | Data only via the app's private endpoints, which we do not reverse-engineer | No documented public API | `maharera_portal` **manual_only** (unchanged) |
| **MahaRERA Appellate Tribunal** `mahareat.maharashtra.gov.in` | Returns the Angular app shell | – | Private app endpoints only | None found | `maharera_tribunal` **manual_only** |
| **eCourts** `services.ecourts.gov.in` | 404 | – | Case status needs a Securimage CAPTCHA: *"Enter the characters shown in the image, or select the audio Captcha"* | None | `ecourts` **blocked_captcha** |
| **NJDG** `njdg.ecourts.gov.in` | 404 | – | Case views behind a CAPTCHA modal (`modal_casedata_captcha`); the open part is aggregate statistics only | No entity-level open data | Documented here; nothing to automate |
| **Bombay High Court** `bombayhighcourt.gov.in` (the `.nic.in` host no longer answers) | 404 | – | Case-status and order search render a canvas CAPTCHA (`renderCaptchaOnCanvas`) | None | `bombay_hc` **blocked_captcha** |
| **Consumer commissions**: e-Daakhil `edaakhil.nic.in`, CONFONET `confonet.nic.in`, e-Jagriti `e-jagriti.gov.in`, NCDRC `ncdrc.nic.in` | e-Daakhil and CONFONET do not answer. e-Jagriti and NCDRC return the JS app shell for robots.txt | – | Data only through private app endpoints | None documented | `consumer_commission` **manual_only** |
| **data.gov.in** | `www.data.gov.in/robots.txt`: `User-agent: * / Disallow: /` | – | The API needs a registered key | No court or insolvency dataset at company level | Documented here; not useful |
| **Indian Kanoon** `indiankanoon.org` | Allows general crawling, with a long list of per-document disallows | The supported automated route is the paid API (`api.indiankanoon.org`): prepaid, INR 0.50 per search and INR 0.20 per document; INR 500 trial credit; non-commercial use may get INR 10,000/month after verification | The API needs an account and key | Paid API | `indian_kanoon` **licensed_only** (key: `INDIAN_KANOON_API_TOKEN`; no adapter built yet) |
| **MCA** (company master data) | – | – | CAPTCHA-gated portal | Licensed aggregators only | `mca` **licensed_only** (unchanged) |

Earlier findings that changed today:
- **NCLT/IBBI** was one `manual_only` row. IBBI's three public lists are now **automated**. nclt.gov.in itself is **blocked_captcha**.
- **Consumer commissions**: e-Daakhil and CONFONET no longer answer. Their successor e-Jagriti is a JS app, so the row stays **manual_only**.

The audit is stored in migration `db/migrations/021_legal_records.sql`, in the `source_registry` notes, and is shown at `/admin/legal` → "Sources and access".

## 2. What is automated

### Collection: `npm run legal:collect` (`src/lib/legal/collect.ts`)

The collector crawls the three IBBI lists in bulk, about 554 pages in total.

**Why bulk.** Searching 13.6k promoter names × 3 lists would be about 41k requests (about 40 hours at 3 s each). A bulk crawl is about 75 times fewer requests. Matching then happens locally.

**How requests are made:**
- Every request goes through `PipelineFetcher`, which:
  - honours robots.txt on every hop;
  - follows same-site redirects only;
  - sends no cookies, forms or logins;
  - detects CAPTCHA and login pages and stops.
- `PipelineFetcher` runs over the SSRF-safe `publicOnlyFetch`.
- Pacing is ≥ 3 s plus up to 1 s of jitter, with one request in flight.

**Resumability:**
- The page cursor lives in `legal_crawl_state`.
- Pages are cached in `data/raw/legal/<source>/pNNNN.html` (gitignored).
- `completed_at` is set only after a complete pass. That date is the public "as of".

**Ordering.** Announcements are crawled oldest-first (`sort=FLD_PA_ANNOUNCE_DATE&direction=asc`) so pages do not shift during a crawl. The two newest-first lists re-read their first 3 pages at the end.

### Parsing (`src/lib/legal/ibbi-parse.ts`, unit-tested)

| List | Kept | Never kept |
|---|---|---|
| Announcements | Type (CIRP, liquidation, voluntary liquidation, pre-pack), announcement date, last date for claims, corporate debtor, applicant (organisations only), document URL | The insolvency professional's name; the debtor address hidden in an HTML comment; individual applicants |
| Claims list | Debtor, **CIN/LLPIN** (an LLPIN is accepted with or without its hyphen), process ("CIRP" or "Liquidation"), latest-claims date (impossible future dates such as 2062 are dropped), source link to IBBI's page for the CIN | IRP/RP/liquidator name |
| NCLT orders | Order date, debtor and case number from the subject `In the matter of X [case]` or `<order type> - X [case]`, remark (order type), PDF URL | `X vs. Y` subjects (personal guarantors are persons) |

Only company and LLP debtor names are kept. Each record stores:
- `source_code`, `record_key` (sha1 of the document URL or claim id);
- `list_url`, `document_url`;
- `fetched_at` (UTC);
- `extraction_method = 'html'` and `parser_version`.

Records are stored in `legal_source_records`.

### Matching: `npm run legal:match` (`src/lib/legal/match.ts`, unit-tested with negative cases)

| Evidence | Published? | `litigation.match_method` / confidence |
|---|---|---|
| CIN/LLPIN on the record = a CIN/LLPIN we hold (`developers.cin_or_llpin` or `promoter_identifiers`) | **Yes** (accepted) | `cin_or_name_address` / 0.9 |
| Exact normalised legal name (`entities/normalise.ts` key: "Pvt. Ltd." = "Private Limited", "&" = "AND", "M/s" dropped, typos such as "Limted" folded), and both names are a company or LLP name. ROC names are unique by law | **Yes** (accepted) | `legal_name` / 0.7 |
| Same name with a different legal form (Limited vs Private Limited vs LLP) | No: review queue | `fuzzy_name` / 0.4, pending |
| Same name apart from plural words or INFRASTRUCTURE/INFRA | No: review queue | same |
| The record's "formerly known as" name equals ours | No: review queue | same |
| Exact name, but our promoter is typed individual/society/trust/government, or the record's CIN differs from ours | No: review queue | same |
| Anything else: a one-letter difference (SAI vs SAM), extra words, a same-named unregistered firm | No candidate at all | – |

Further rules:
- Records attach to the **promoter** (`developer_id`), never directly to a project. A project page shows them as "About the promoter X".
- A project is never linked because developer names look alike.
- A re-run is idempotent:
  - Rows with a human decision (`reviewed_by`) keep their status, method and confidence.
  - Automated rows whose record no longer matches are removed.
- `legal_checks` stores, per promoter and per source, the snapshot date, the exact-match count and the review count. This drives "Last checked … ; sources checked …".

### Pipeline integration

`src/lib/legal/pipeline-adapter.ts` registers three Agent E adapters with `registerAgent`. They are listed in `ADAPTER_MODULES` (`src/lib/pipeline/adapters.ts`).

- **Sources:** `ibbi_public_announcements`, `ibbi_claims`, `ibbi_nclt_orders`.
- **Scope:** phases 0 and 4; entity = promoter.
- **Each task** matches one promoter against the stored snapshot.
- **No snapshot:** if there is no complete pass younger than 14 days, the task fails with `snapshot_missing` or `snapshot_stale`. It never reports "not found" without a snapshot.
- **Results:** `not_found` notes list the source checked. Persistence goes through the adapter's `persist` hook, into `litigation` and `legal_checks`.
- **`indian_kanoon`** is registered for routing only: one task per promoter, gated as `licensed_only`.

## 3. What is manual

`/admin/legal` (editors; every action calls `assertRole('editor')` and writes `audit_log`) has three parts:

1. **Record a case found by hand**, for sources that cannot be automated: MahaRERA complaints and orders, the Appellate Tribunal, eCourts, the Bombay High Court, NCLT and consumer commissions.
   - First search for a project (RERA ID or name) or a promoter (name, CIN or #id), then fill in:
     - forum, case number, case type, status;
     - filing, order and next dates;
     - a **short neutral summary** (10–600 characters, only what the record states);
     - a **required source URL**.
   - The row is stored with `match_method = 'manual'`, confidence 1.0, `extraction_method = 'manual'`, `entry_kind = 'manual'`, and is accepted by the entering editor.
   - Audit action: `legal.manual_add`.
2. **Records**: tabs for pending, accepted and rejected, filtered by source. Each pending candidate shows:
   - what the record says (debtor, type, date, status);
   - our promoter, with its number of projects;
   - the reason it is a candidate;
   - a link to the source.
   - **Approve** or **Reject** (a note is required to reject). Audit actions: `legal.review_approve` / `legal.review_reject`.
3. **Sources and access**: the audit table with crawl progress.

The pipeline's manual queue (`/admin/pipeline` → "Export manual queue") also lists one task per promoter or project for every blocked or manual source.

## 4. Public display

`apps/web/src/components/profile/LegalSection.tsx` is a server component that loads its own data through `getLegalSummary`.

**Only accepted rows are shown:**
- exact matches;
- staff-approved candidates;
- staff-entered cases.

**Wording is factual:**
- "Listed in IBBI public announcement (CIRP), 12 Nov 2026 — source"
- "Listed on the IBBI claims list as under Liquidation (claims list updated 16 Nov 2026) — source"
- "NCLT order published by IBBI: Admission - Final Order, 6 Nov 2026 (case CP(IB) 771/(MB)2025) — source"
- "MahaRERA complaint: case … (Complaint); status as recorded: Disposed; filed 5 Jan 2024 — source"

Every record also shows what it is about and how it matched: "About the promoter X; matched by exact company name · retrieved 17 Nov 2026".

**Footer:** "Last checked <date>; sources checked: …", then "Not checked automatically (CAPTCHA, login, licence or no public list): …".

**Empty results:** "No records found in <sources> as of <date>". The section never says "clean".

## 5. Commands

```bash
cd apps/web
npm run db:migrate                         # 021_legal_records.sql
npm run legal:collect                      # crawl (resumable; skips a list completed < 7 days ago; --fresh to force)
npm run legal:collect -- --source ibbi_claims --max-minutes 20
npm run legal:match                        # match all promoters; idempotent
npm run legal:match -- --dry-run
npm run legal:spotcheck -- --n 10          # re-open sources for a random sample of published matches
npm run pipeline:plan -- --phase 4 && npm run pipeline:run -- --phase 4   # same matching through the orchestrator
npx vitest run src/lib/legal
```

Refresh weekly with `legal:collect`, then `legal:match`. IBBI adds about 20 announcements a day.

## 6. Results (run of 2026-11-17)

### Crawl

| List | Pages | Rows seen | Records stored | Rows skipped | Complete pass (UTC) |
|---|---|---|---|---|---|
| IBBI public announcements | 151 | 15,045 | 12,597 (duplicates by document URL merged) | Non-company debtors (foundations, trusts) | 2026-11-17 11:18 |
| IBBI claims list | 80 | 7,925 | 7,298, of which 7,291 carry a CIN/LLPIN | – | 2026-11-17 11:23 |
| NCLT orders on IBBI | 323 | 32,240 | 24,873 | 1,921 "vs." subjects (personal guarantors), 385 non-company names, 187 unrecognised subjects | 2026-11-17 12:08 |

The crawl made about 560 requests at ≥ 3 s each. It met no CAPTCHA and no robots block.

### Matching (13,965 promoter rows)

| | Announcements | Claims list | NCLT orders | Total |
|---|---|---|---|---|
| Exact matches, published (`legal_name`, 0.7) | 125 | 81 | 205 | **411** rows |
| Promoters with a published match | 99 | 74 | 105 | **126** distinct promoters |
| Review candidates (pending) | 4 | 3 | 6 | **13** |

- **Projects flagged:** 376 MMR registrations (all published projects) belong to the 126 promoters with a published record.
- **No CIN matches yet**, because we hold no promoter CINs.
- **All 13,965 promoter rows** have `legal_checks` rows for all three lists. Their pages show "Last checked 17 Nov 2026".

Examples of review candidates:
- "Bhavya Infrastructures India Pvt Ltd" vs "Bhavya Infrastructure India Private Limited"
- "Neelkanth Realtors Pvt Ltd" vs "Neelkanth Realtors Limited"
- "Shreedham Construction Pvt Ltd" vs "Shreedham Constructions Private Limited"

### Spot-check (`npm run legal:spotcheck -- --n 10`, final sample)

Each sample was re-opened at the source. For announcements and NCLT orders, the check used IBBI's own name search. For the claims list, it used IBBI's page for the record's CIN.

| # | List | IBBI record | Our promoter | Result |
|---|---|---|---|---|
| 1 | Announcements | PSK DEVELOPERS PRIVATE LIMITED, CIRP, 11 Oct 2024 | PSK Developers Pvt. Ltd. | Confirmed |
| 2 | Announcements | Ahinsa Buildtech Pvt. Ltd., CIRP, 12 Nov 2019 | AHINSA BUILDTECH PVT LTD | Confirmed |
| 3 | Announcements | Richa Realtors Private Limited, CIRP, 24 Mar 2022 | Richa Realtors Private Ltd. | Confirmed by hand. IBBI's full-name search returned 0 results; a search for "Richa" lists it (applicant Muthoot Fincorp) |
| 4 | Announcements | D S Kulkarni Developers Ltd., CIRP, 30 Sep 2019 | D S Kulkarni Developers Limited | Confirmed |
| 5 | NCLT orders | SAHYOG HOMES LIMITED, Admission - Final Order, 28 May 2025 | Sahyog Homes Limited | Confirmed |
| 6 | NCLT orders | Karrm Infrastructure Private Limited, ADMITTED, 29 Feb 2024 | KARRM INFRASTRUCTURE PRIVATE LIMITED | Confirmed |
| 7 | NCLT orders | Shamik Enterprises Private Limited, OTHERS, 7 Feb 2024 | Shamik Enterprises Pvt Ltd. | Confirmed |
| 8 | NCLT orders | Kohinoor CTNL Infrastructure Company Pvt. Ltd., Approval of Resolution Plan, 21 Feb 2018 | Kohinoor CTNL Infrastructure Company Private Limited | Confirmed |
| 9 | Claims list | Point Developers Private Limited, CIN U45202MH2011PTC213880, CIRP | POINT DEVELOPERS PVT. LTD | Confirmed on the CIN page |
| 10 | Claims list | CHAUBEY REALTIES PRIVATE LIMITED, CIN U70102MH2011PTC216970, CIRP | CHAUBEY REALTIES PRIVATE LIMITED | Confirmed on the CIN page |

Earlier samples also checked out. Each failure was in the checking method, not in a match, and each was fixed:
- G. S. Constro & Infra (Liquidation, 16 May 2026): IBBI's search returns nothing when the term contains "&".
- HDIL (CIRP, claims list): its claim-details page leaves the name blank, so the source link now points to the CIN page.
- Radius Project Developers LLP: its link uses the unhyphenated LLPIN `AAC4706`, which the parser now accepts.

There was **no false match** in 30 sampled published rows.

### Orchestrator check

Planned and ran phase 4 for P51800012809 (`--force-entry`). The orchestrator handled each source as expected:

| Source | Outcome |
|---|---|
| `ibbi_public_announcements`, `ibbi_claims` | `done` through the adapter (0.48 s/task) |
| `ibbi_nclt_orders` | `failed` with `snapshot_missing` before its crawl finished, as designed (retried later) |
| `maharera_complaints`, `maharera_tribunal`, `consumer_commission`, `indian_kanoon` | `manual_queue` |
| `ecourts`, `bombay_hc`, `nclt_ibbi` | `blocked_captcha` |

## 7. Limits and owner decisions

- **No CINs on file.** `developers.cin_or_llpin` is empty for all 13,965 rows, so every published match today is an exact company/LLP name match (0.7).
  - The claims list carries CINs. Entering promoter CINs at `/admin/promoters`, or buying MCA data, turns those matches into CIN matches (0.9) and also catches renamed companies.
- **Not covered automatically:** MahaRERA complaints and orders, consumer cases and court cases. These are the bulk of homebuyer disputes. Covering them needs either:
  - staff time, at `/admin/legal`; or
  - a licensed legal-data provider (Indian Kanoon API, a paid court-data vendor).
- **IBBI covers insolvency only.** It covers corporate debtors, not partnership firms or proprietors (about 9.9k of our promoters have no company/LLP suffix), and not projects.
- **Project-level flags are promoter-level facts.** A promoter's insolvency is shown on all its projects, clearly labelled "About the promoter".
