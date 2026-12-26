# Enrichment pipeline: orchestrator

This is the orchestrator core for the MahaRERA enrichment spec in [prompt/rera_enrichment_multi_agent_prompt.md](../prompt/rera_enrichment_multi_agent_prompt.md). It plans work, decides what each source may do, runs adapters politely, validates their output, stores it with provenance, and reports progress.

It does not scrape anything itself. Each source is handled by an **adapter** (a `PipelineAgent`) that other modules register. A source runs only if `source_registry.access` allows it.

Code: `apps/web/src/lib/pipeline/`. Admin page: `/admin/pipeline`. Tables (migration 011, plus 012 for two internal sources): `pipeline_jobs`, `pipeline_batches`, `raw_evidence`, `source_registry`, `conflict_log`, `record_history`, `field_provenance`.

## Architecture

```
input RERA IDs ─▶ planner ─▶ pipeline_batches (500 projects) + pipeline_jobs (phase, entity, source)
                                   │
            orchestrator loop ◀────┘
              1. stop rule pending? → refuse
              2. entry condition (earlier phases passed exit) → else refuse (--force-entry is recorded)
              3. per open batch, per queued job:
                   gate(source_registry.access, adapter, credential)
                     ├─ manual_only / licensed without credential → manual_queue
                     ├─ blocked_captcha / blocked_auth             → that status (manual queue)
                     ├─ policy_excluded / unknown source           → skipped_policy
                     ├─ automated without adapter                  → stays queued (no_agent_registered)
                     └─ run → adapter.run(task, ctx)               ≤ 4 per domain; limiter spaces requests
                   validate hand-off (zod contract) → persist with provenance (one transaction)
                   failed → retry ≤ 3 attempts, backoff 1, 2, 4 min (run_after)
              4. checkpoint pipeline_batches.stats_json → progress report → stop rule
              5. exit criteria
```

| Module | Role |
|---|---|
| `contract.ts` | Zod schema for the spec's AGENT HAND-OFF CONTRACT; `istIso()`, `taskId()`, `parseHandOff()` |
| `agent.ts` | `PipelineAgent` interface, registry (`registerAgent`), access `gate()` |
| `adapters.ts` | Adapter manifest: the one file that imports adapter modules |
| `phases.ts` | Phases 0–6: agents, entry requirements, the source → entity map, constants |
| `validate.ts` | RERA ID validation and dedupe |
| `planner.ts` | Batches and idempotent jobs; pilot sample; `input_rejects.csv` |
| `queue.ts` | Claim, finish, retry with backoff, recover stale jobs, re-queue, checkpoint |
| `limiter.ts` | `DomainLimiter` (2–3 s with jitter, ≤ 4 concurrent, 429/5xx backoff) and `PipelineFetcher` (robots.txt, same-site redirects, CAPTCHA/login detection) |
| `evidence.ts` | Raw evidence files and `raw_evidence` rows |
| `provenance.ts` | `writeField`: provenance, MahaRERA wins, verified protection, history |
| `persist.ts` | Generic persistence of hand-off records into our tables |
| `stats.ts` | Batch statistics, stop rule, progress text |
| `exit.ts` | Entry and exit criteria; core fill rate |
| `orchestrator.ts` | The loop (`runPhase`), stop state |
| `exports.ts` | Manual-review CSV, `pilot_report.md`, progress summary |
| `dashboard.ts` | Read model for `/admin/pipeline` |

## Input validation

RERA IDs are trimmed, unquoted, upper-cased and de-duplicated, then checked with the app's own `RERA_ID_PATTERN` (`src/lib/format.ts`):

```
^P(\d{11}|[RMCP]\d{13})$
```

**This differs from the spec on purpose.** The spec's `^P5\d{10}$` would reject the newer 15-character IDs (PR/PM/PC/PP + 13 digits) that the registry already holds.

Rejects are written to `data/pipeline/input_rejects.csv` with columns `position, input, reason, checked_at_utc`. The reasons are `invalid_format`, `duplicate` and `not_in_registry`.

## Planning

- **Batches:** 500 projects per batch, ordered by `rera_registrations.status`: ongoing (active), then ongoing_extended, then completed, then lapsed / deregistered (revoked), then abeyance.
- **Entities:** one job per `(phase, entity_id, source)`.
  - The entity is the RERA ID for per-project sources.
  - It is `developers.id` for per-promoter sources (`mca`, `ecourts`, `bombay_hc`, `nclt_ibbi`, `consumer_commission`, `developer_site_logo`). A registered adapter's `entityType` overrides this.
  - A promoter's jobs go into the batch where the promoter first appears.
- **Idempotent upsert:** the unique key `(phase, entity_id, source)` means re-planning never duplicates a job or resets its status. Failed jobs are re-run explicitly with `--requeue-failed` (or "Re-queue failed" in the admin page).
- **Pilot (Phase 0):** `--pilot 50` selects a deterministic, mixed sample:
  - the reference project P51800046272;
  - quotas of ongoing, extended, completed, lapsed, revoked (deregistered), abeyance, plotted, commercial and mixed projects;
  - projects with ≥ 500 units, standing in for "multi-building", because the registry has no building count.

## Phases, entry and exit

| Phase | Agents | Requires | Exit (checked in `exit.ts`) |
|---|---|---|---|
| 0 Pilot | A–H, Q | – | Core field fill rate ≥ 95% on pilot projects; zero unhandled exceptions; no open tasks |
| 1 Core extraction | A | 0 | ≥ 98% of A tasks done; no failure without an error_code |
| 2 Documents + entities | B, C | 1 | C done 100%; B done ≥ 90% |
| 3 Corporate registry | D | 2 | D done ≥ 90% |
| 4 Litigation | E | 3 | every E task screened, blocked or queued (none failed or open) |
| 5 Market, media, location | F, G, H | 2 | F ≥ 60%, G ≥ 50%, H ≥ 95% done |
| 6 QA | Q | 4, 5 | Q done 100%; no project below completeness 60 without a reason |

"Open tasks" excludes tasks held for a missing adapter.

The **core fill rate** is the share of 20 core fields that are non-null:
- **9 registry fields:** name, promoter, status, type, registration date, the two completion dates, units, pincode.
- **8 project-page fields:** land area, sanctioned built-up area, CTS, lat, long, litigation, encumbrance, planning authority.
- **3 nested views:** buildings, unit types, parking.

Phase 7 (refresh) is not part of this loop. Schedule re-plans of phase 1 for changed projects.

## Access gate (`source_registry.access`)

| Access | What happens |
|---|---|
| `automated` | Runs if an adapter is registered; otherwise the job stays `queued` with `error_code = no_agent_registered` and runs on a later pass |
| `manual_only` | `manual_queue` (`manual_only`) |
| `licensed_only` | Runs only if the credential env var is set (adapter's `credentialEnv`, default `PIPELINE_CREDENTIAL_<SOURCE>`, e.g. `PIPELINE_CREDENTIAL_MCA`); otherwise `manual_queue` (`licensed_no_credential`) |
| `blocked_captcha` / `blocked_auth` | That status (`source_blocked_*`). These jobs are part of the manual-review queue |
| `policy_excluded` | `skipped_policy` |
| (not in the registry) | `skipped_policy` (`source_not_registered`) |

A disallowed source is never run, even if an adapter exists.

If an adapter itself returns `blocked_captcha` or `blocked_auth`, the orchestrator stops dispatching that source for the rest of the run (spec rule 6). Update `source_registry` afterwards.

Migration 012 adds `internal_entity_resolver` (C) and `internal_qa` (Q) as `automated` sources, because `pipeline_jobs.source` is a foreign key to the registry.

## Politeness (`limiter.ts`)

- **Spacing:** at most one request **start** per domain every 2 s plus up to 1 s of random jitter, or the robots.txt `Crawl-delay` when that is longer.
- **Concurrency:** at most 4 requests in flight per domain. The orchestrator also runs at most 4 tasks per domain (`max_parallel_per_domain = 4`), with 16 tasks overall.
- **Backoff:** on HTTP 429/5xx or a network error, the whole domain backs off for 5 s · 2^(n−1), capped at 5 min. A longer `Retry-After` is honoured. Requests are retried at most 3 times.
- **robots.txt:** fetched first, parsed with `src/lib/enrich/robots.ts`, and applied to every redirect hop.
  - 401, 403, 429, 5xx or unreachable means "disallow all".
  - A `Crawl-delay` over 60 s means the site is skipped.
- **Request rules:**
  - Generic User-Agent (`USER_AGENT` from `src/lib/enrich/fetcher.ts`).
  - No cookies, logins or forms.
  - Same-site redirects only.
  - 20 s timeout and a 25 MB cap per request.
- **Blocks:** `detectBlock(html)` flags CAPTCHA and login pages so the adapter can return `blocked_*`.

## Raw evidence (`evidence.ts`)

`ctx.saveEvidence({ body, ext })` stores `raw/{source}/{entity}/{fetched_at}.{ext}`, where `fetched_at` is in IST, e.g. `20261117T150405.123IST`.

- **Where:** under `<repo>/data/raw/`, which is gitignored and never served. When `S3_*` is configured, it goes to S3 through `putFile` instead; use a private bucket.
- **Database row:** a `raw_evidence` row records the sha256, mime type, size and job.
- **Duplicates:** identical content for the same source and entity is stored once.

## Provenance (`provenance.ts`)

Every value goes through `writeField`:

1. **Provenance row.** A `field_provenance` row is written with:
   - `source_name`, and `source_ref` (the URL);
   - `retrieved_at` (UTC);
   - the `confidence` class: ≥ 0.9 verified, ≥ 0.5 indicative, > 0 estimated;
   - `confidence_score` and `extraction_method`.
2. **MahaRERA wins.** Sources of kind `registry` / `registry_derived` (MahaRERA and the AskRera snapshot) win on regulated fields: land area, units, carpet area, dates, promoter, status, and the building, unit-type and parking row sets. A different value from any other source is not applied; it is stored as non-current provenance plus a `conflict_log` row with `resolution = 'maharera_wins'`.
3. **Verified protection.** A verified value (score ≥ 0.9) is never overwritten by a lower-confidence value. A `conflict_log` row with `resolution = NULL` is opened for manual review.
4. **History.** Before any overwrite, the old value goes to `record_history`.
5. **Null values.** A null incoming value never erases a stored one.

When a field has no provenance yet, the existing table value counts as the current value, using its row's source. Examples: `rera_registrations.source_id`, or `proposed_completion` as the baseline for `rera_project_details.revised_completion`.

`sources` rows are resolved from the registry code: `askrera_csv` maps to `askrera_maharera_projects`, and other codes use the same code. A missing row is created from `source_registry`.

### Generic persistence (`persist.ts`)

| Hand-off table | Written to | Provenance entity / field |
|---|---|---|
| `project` / `rera_project_details` | `rera_project_details` columns; registry-only columns (`status`, `total_units`, …) to `rera_registrations` | `rera_project_details` or `rera_registration` / column |
| `promoter` / `developers` (promoter tasks) | `developers` registry columns (CIN, status, capital, …) | `developer` / column |
| `building`, `unit_type`, `parking`, `professional`, `agent`, `location_context` | `rera_*` child table, replaced as a whole row set for the project (for `location_context`, per source) | table name / `rows` (or `rows.{source}`) |
| `conflicts[]` | `conflict_log` as reported | – |

- **Field aliases:** `project_name` maps to `registered_name`; `proposed_completion_original` and `proposed_completion_revised` map to the completion columns.
- **Ignored and dropped fields:** key fields (`rera_no`, `id`, …) are ignored. Unknown columns are dropped and listed in the job result.
- **Other tables** (litigation, documents, QPR, media) need the adapter's own `persist` hook.
- **Partial writes:** if some values violate a database constraint, a `done` job becomes `partial` with `persist_partial`.

## Stop rule and progress

After every batch, the checkpoint (`pipeline_batches.stats_json.final`) and the printed report contain:
- tasks completed, and failed tasks by `error_code`;
- tasks blocked, in the manual queue, skipped or awaiting an adapter, each by source;
- average seconds per task;
- remaining tasks and ETA;
- the top 3 errors, each with a suggested fix.

Bounded runs write `progress` instead of `final`.

**Stop rule.** The run halts (batch status `stopped`) when:
- a source's failure rate (failed ÷ tasks dispatched to its adapter) is above 20% in two consecutive batches in which it ran; or
- a source's parser fill rate drops by more than 10 percentage points from its previous batch.

The fill rate is the share of an adapter's `expectedFields` that are non-null; without `expectedFields`, it uses the fields present.

No phase runs until a human records a decision:
- in the admin page: "Record decision and resume"; or
- on the command line: `npm run pipeline:run -- --ack-stop "what was fixed"`.

## Running it

| Command | What it does |
|---|---|
| `npm run pipeline:plan -- --phase 0 --pilot 50` | Plan the pilot |
| `npm run pipeline:plan -- --phase 1 [--input ids.txt \| --rera P5…,P5… \| --limit N] [--dry-run]` | Plan a phase |
| `npm run pipeline:run -- --phase 0` | Run all open batches (waits for retries; `--no-wait` to skip) |
| `npm run pipeline:run -- --phase 1 --limit 25 --rera P51800046272` | Bounded run for specific projects |
| `npm run pipeline:run -- --phase 0 --dry-run` | Gate decisions only; nothing fetched or written |
| `npm run pipeline:run -- --phase 1 --force-entry` | Override the entry condition (recorded) |
| `npm run pipeline:run -- --phase 1 --requeue-failed` | Re-run the failed subset |
| `npm run pipeline:run -- --adapter src/lib/x/adapter.ts` | Load an adapter module without editing the manifest |
| `npm run pipeline:export [-- --manual-queue \| --pilot \| --progress]` | Write `data/pipeline/reports/` |

The admin page `/admin/pipeline` is open to editors; its actions are admin-only. It has:
- phase cards with entry and exit status;
- source access badges;
- tasks by status and recent batches;
- the stop-rule state;
- the manual queue by source;
- buttons: "Plan phase N", "Run next batch" (≤ 25 adapter tasks or 60 s, synchronous), "Re-queue failed", "Export manual queue (CSV)" and "Write reports".

Tests: `npx vitest run src/lib/pipeline` runs the unit tests. Set `PIPELINE_TEST_DATABASE_URL=mysql://root@127.0.0.1:3306/vpapp_pipeline_test` to also run the integration test; its database must end with `_pipeline_test`, and the test recreates it and migrates it to 012.

## How to write an adapter

An adapter handles **one source** (a `source_registry.code`) for one or more phases. It returns exactly one hand-off per task. It must not write to the database itself unless it supplies `persist`.

```ts
// src/lib/<your-agent>/pipeline-adapter.ts
import { registerAgent } from "@/lib/pipeline/agent";
import { emptyHandOff, istIso, type HandOff } from "@/lib/pipeline/contract";
import { detectBlock } from "@/lib/pipeline/limiter";

registerAgent({
  code: "H",                       // spec agent letter
  phase: [0, 5],                   // include 0 to take part in the pilot
  source: "osm",                   // must exist in source_registry; its access decides if run() is ever called
  entityType: "rera",              // or "promoter" (task.entityId = developers.id)
  name: "OSM points of interest",
  parserVersion: "2026-11-17.1",   // freeze after the pilot (Phase 0 step 5)
  expectedFields: { location_context: ["poi_type", "poi_name", "distance_m"] }, // drives the fill-rate stop rule
  // credentialEnv: "MCA_API_KEY", // licensed_only sources
  // timeoutMs: 120_000,
  async run(task, ctx): Promise<HandOff> {
    const res = await ctx.fetcher.get(`https://example.org/api?q=${task.entityId}`); // polite, robots-checked
    if (!res.ok) {
      return emptyHandOff(task.taskId, "failed", { error_code: res.errorCode, notes: res.reason });
    }
    const block = detectBlock(res.text());
    if (block) {
      return emptyHandOff(task.taskId, block === "captcha" ? "blocked_captcha" : "blocked_auth", { error_code: `${block}_shown` });
    }
    const path = await ctx.saveEvidence({ body: res.body, ext: "json", fetchedAt: res.fetchedAt });
    const rows = parse(res.text());              // your parser; never invent values
    if (!rows.length) {
      return emptyHandOff(task.taskId, "not_found", { notes: "checked: osm overpass within 2 km" });
    }
    const _provenance = {
      source_name: "OpenStreetMap (Overpass)",
      source_url: res.finalUrl,
      fetched_at: istIso(res.fetchedAt),
      confidence: 0.7,
      extraction_method: "api" as const,
    };
    return {
      task_id: task.taskId, status: "done", error_code: null, notes: "",
      records: { location_context: rows.map((r) => ({ ...r, _provenance })) },
      conflicts: [], raw_evidence_paths: [path],
    };
  },
});
```

Then add `() => import("@/lib/<your-agent>/pipeline-adapter")` to `ADAPTER_MODULES` in `src/lib/pipeline/adapters.ts`. Until then, use `--adapter` on the CLI.

Rules the orchestrator enforces, or that you must follow:

- **Task ID.** Echo `task.taskId` as `task_id`. Do not build it yourself: it is `phase{N}:{entity}:{source}` and the phase varies (0 for the pilot). A mismatch fails the job with `contract_violation`.
- **`fetched_at`.** Use ISO 8601 in IST (`istIso()`), e.g. `2026-11-17T15:04:05+05:30`.
- **`confidence`.** Use 0–1.
- **`extraction_method`.** One of `html | api | pdf_text | pdf_ocr | manual | import`.
- **Status rules:**

  | Status | Must have |
  |---|---|
  | `done` / `partial` | at least one record |
  | `not_found` | `notes` listing the sources checked (spec rule 4) |
  | `failed` / `blocked_*` | an `error_code`; `blocked_*` returns no records |

- **Errors.** Return `failed` with an `error_code`; don't throw. A thrown error counts as an unhandled exception, which blocks the pilot exit. Failed tasks are retried up to 3 times. `contract_violation` and `persist_error` are not retried.
- **Requests.** Use `ctx.fetcher` for every request (politeness, robots.txt). Pass `ctx.signal` to long operations; the task is aborted at its timeout.
- **Evidence.** Store raw evidence with `ctx.saveEvidence` and list the paths in `raw_evidence_paths`.
- **Records.** Use our column names (see Generic persistence), or the spec's table names (`project`, `building`, `unit_type`, …). Carpet area in sq ft and available units are generated columns, so send square metres and booked units only.
- **Conflicts.** Report mismatches you detect yourself (e.g. Agent F's carpet area off by more than 5%) in `conflicts[]`. They go to `conflict_log` unchanged.
- **Personal data.** Never collect it (spec rule 9). Never bypass a CAPTCHA or login.
- **Tables the generic persister does not cover.** Implement `persist(handoff, task, conn)`. It runs inside the job's transaction; return the tables written. Call `writeField` from `@/lib/pipeline/provenance` for every value so MahaRERA-wins and history still apply.
- **Testing.** Unit-test the parser. For an end-to-end check, register a fake `fetchImpl` through `new PipelineFetcher({ fetchImpl })` and pass it as `runPhase({ fetcher })`. `pipeline.integration.test.ts` shows fake adapters against a real test database.

**Wrapping an existing adapter.** The Agent A/B module `src/lib/rera-profile/adapter.ts` exposes `mahareraPortalAdapter(reader).run(reraNo)` and hard-codes `phase1:` in its task id. To plug it in, wrap it: call `run(task.entityId)`, then set `task_id = task.taskId` before returning. The orchestrator never calls `maharera_portal` while it is `manual_only`; the wrapper matters once an official release reader exists.

## Limitations

- **One orchestrator process at a time.** Claims are atomic (a conditional UPDATE), but the per-domain limiter is in-process, so two concurrent runs would each allow 4 requests per domain.
- **"Run next batch" is synchronous** (≤ 25 tasks or 60 s). Long phases should run from the CLI, e.g. under PM2 or a scheduled task.
- **Retries:** backoff waits happen in the CLI run (default) or on the next invocation (`--no-wait`, admin page).
- **Stop rule:** the failure rate counts only tasks dispatched to adapters. Gate decisions (manual / blocked / policy) are reported but never trigger the stop rule.
- **Generic persistence** covers project details, the registry fields, promoter registry fields and the `rera_*` child tables. Other tables need the adapter's `persist` hook.
- **`record_history.old_value` / `new_value`** are truncated to 2,000 characters for row sets. The full previous row set stays in the superseded `field_provenance.value_json`.
- **`data/pipeline/`** (reports, rejects) is not gitignored. Only `data/raw/` is.
