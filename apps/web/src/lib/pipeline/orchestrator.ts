import "server-only";
/**
 * Orchestrator loop (spec → ORCHESTRATOR LOOP):
 *
 *   assert entry condition (earlier phases passed their exit criteria; --force-entry overrides and is recorded)
 *   for each open batch of the phase (planned order = priority order):
 *     gate every queued job on source_registry.access (manual_queue / blocked_* / skipped_policy / held)
 *     dispatch runnable jobs to their adapters, ≤ 4 in parallel per domain (the limiter also spaces requests)
 *     validate each hand-off against the contract, persist it with provenance, store raw evidence
 *     retry failed tasks up to 3 attempts with exponential backoff (run_after)
 *     checkpoint the batch (stats_json), report progress, apply the stop rule
 *   evaluate exit criteria
 *
 * Bounded runs (admin "Run next batch"): `maxTasks` and `deadlineMs` stop dispatching new tasks; the batch is
 * checkpointed as in-progress and continues on the next call. Re-running is always safe (idempotent jobs).
 */
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { gate, getAgent, listAgents, type AgentContext, type AgentTask, type JobStatus, type PipelineAgent, type SourceAccess } from "./agent";
import { parseHandOff, taskId, type HandOff } from "./contract";
import { saveEvidence } from "./evidence";
import { evaluateEntry, evaluateExit, type ExitResult } from "./exit";
import { PipelineFetcher, realClock } from "./limiter";
import { persistHandOff, fillRate, type PersistSummary } from "./persist";
import { MAX_PARALLEL_PER_DOMAIN, phaseDef } from "./phases";
import { planPhase, type PlanResult } from "./planner";
import {
  batchJobsWithResults, checkpointBatch, claimJob, finishJob, markBatchRunning, nextRetryAt, openBatches, queuedJobs, recoverStale,
  scheduleRetry, shouldRetry, type JobRow,
} from "./queue";
import {
  computeBatchStats, evaluateStopRule, formatProgress, type BatchStats, type JobMeta, type ProgressReport, type SourceStats, type StopDecision,
} from "./stats";

export type RunOptions = {
  phase: number;
  /** Max tasks dispatched to adapters in this run (gate decisions are not counted). */
  limit?: number;
  /** Only these projects (and their promoters). Unplanned IDs are planned first (not in dry-run). */
  reraIds?: readonly string[];
  /** Show what would happen; no adapter runs, nothing is written. */
  dryRun?: boolean;
  /** Stop dispatching new tasks after this many ms (bounded admin runs). */
  deadlineMs?: number;
  /** Process at most this many batches. */
  maxBatches?: number;
  /** Wait for retries whose run_after is in the future (CLI); default false. */
  waitForRetries?: boolean;
  maxParallelPerDomain?: number;
  forceEntry?: boolean;
  /** Who forced entry / started the run (recorded in checkpoints). */
  actor?: string;
  fetcher?: PipelineFetcher;
  onReport?: (r: ProgressReport, text: string) => void;
  log?: (msg: string) => void;
  /** Injectable for tests. */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  env?: Record<string, string | undefined>;
};

export type StopState = { batchId: number; phase: number; batchNo: number; reasons: string[]; at: string };

export type RunResult = {
  phase: number;
  dryRun: boolean;
  stoppedBy: "complete" | "limit" | "deadline" | "halted" | "entry_not_met" | "stop_pending" | "no_work" | "max_batches";
  message: string;
  dispatched: number;
  gated: Record<string, number>;
  /** Dry run: tasks that would be dispatched, per source. */
  wouldRun: Record<string, number>;
  reports: ProgressReport[];
  halted: StopDecision | null;
  entry: { met: boolean; forced: boolean; requires: ExitResult[] };
  exit: ExitResult | null;
  plan: PlanResult | null;
};

const DEFAULT_TIMEOUT_MS = 120_000;
const GLOBAL_PARALLEL = 16;

/* ---------------------------------------------------------------- stop state */

export async function pendingStop(): Promise<StopState | null> {
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT id, phase, batch_no, stats_json FROM pipeline_batches
     WHERE status = 'stopped' AND JSON_VALUE(stats_json, '$.stop.acknowledged_at') IS NULL ORDER BY id DESC LIMIT 1`,
  );
  if (!rows.length) return null;
  const s = JSON.parse(rows[0].stats_json ?? "{}") as { stop?: { reasons?: string[]; at?: string } };
  return { batchId: Number(rows[0].id), phase: Number(rows[0].phase), batchNo: Number(rows[0].batch_no), reasons: s.stop?.reasons ?? [], at: s.stop?.at ?? "" };
}

/** Human decision recorded: the stopped batch is closed and runs may continue. */
export async function acknowledgeStop(batchId: number, note: string, actor: string): Promise<void> {
  const [rows] = await pool().query<RowDataPacket[]>("SELECT stats_json FROM pipeline_batches WHERE id = ? AND status = 'stopped'", [batchId]);
  if (!rows.length) throw new Error("No stopped batch with that id.");
  const s = JSON.parse(rows[0].stats_json ?? "{}") as Record<string, Record<string, unknown>>;
  s.stop = { ...(s.stop ?? {}), acknowledged_at: new Date().toISOString(), acknowledged_by: actor, decision_note: note.slice(0, 1000) };
  await pool().query("UPDATE pipeline_batches SET stats_json = ?, status = 'done' WHERE id = ?", [JSON.stringify(s), batchId]);
}

/* ---------------------------------------------------------------- helpers */

async function loadAccess(): Promise<Map<string, { access: SourceAccess; domain: string }>> {
  const [rows] = await pool().query<RowDataPacket[]>("SELECT code, access, base_url FROM source_registry");
  return new Map(
    rows.map((r) => {
      let domain = `source:${r.code}`;
      try {
        if (r.base_url) domain = new URL(r.base_url).hostname.replace(/^www\./, "");
      } catch {
        /* keep source key */
      }
      return [r.code as string, { access: r.access as SourceAccess, domain }];
    }),
  );
}

async function promoterIdsOf(reraIds: readonly string[]): Promise<string[]> {
  if (!reraIds.length) return [];
  const [rows] = await pool().query<RowDataPacket[]>("SELECT DISTINCT developer_id FROM rera_registrations WHERE rera_id IN (?) AND developer_id IS NOT NULL", [reraIds]);
  return rows.map((r) => String(r.developer_id));
}

/** Per-source stats of the most recent finished batch (same phase, before `batchId`) in which each source ran. */
async function previousSourceStats(phase: number, batchId: number): Promise<Record<string, SourceStats>> {
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT stats_json FROM pipeline_batches WHERE phase = ? AND id <> ? AND status IN ('done','stopped') AND finished_at IS NOT NULL
     ORDER BY finished_at DESC, batch_no DESC LIMIT 50`,
    [phase, batchId],
  );
  const out: Record<string, SourceStats> = {};
  for (const r of rows) {
    const st = (JSON.parse(r.stats_json ?? "{}") as { final?: BatchStats }).final;
    for (const [src, ps] of Object.entries(st?.per_source ?? {})) if (!out[src] && ps.dispatched > 0) out[src] = ps;
  }
  return out;
}

async function phaseRemaining(phase: number): Promise<{ runnable: number; awaiting: number }> {
  const [[r]] = await pool().query<RowDataPacket[]>(
    `SELECT SUM(status IN ('queued','running') AND (error_code IS NULL OR error_code <> 'no_agent_registered')) AS runnable,
            SUM(status = 'queued' AND error_code = 'no_agent_registered') AS awaiting
     FROM pipeline_jobs WHERE phase = ?`,
    [phase],
  );
  return { runnable: Number(r.runnable ?? 0), awaiting: Number(r.awaiting ?? 0) };
}

function parseMeta(resultJson: string | null): JobMeta | null {
  if (!resultJson) return null;
  try {
    return (JSON.parse(resultJson) as { meta?: JobMeta }).meta ?? null;
  } catch {
    return null;
  }
}

function adapterLabels(phase: number): string[] {
  return listAgents()
    .filter((a) => a.phase === phase)
    .map((a) => `${a.agent.code} / ${a.source}${a.agent.name ? ` (${a.agent.name})` : ""}${a.agent.parserVersion ? ` parser ${a.agent.parserVersion}` : ""}`);
}

class TaskTimeout extends Error {
  constructor(ms: number) {
    super(`task exceeded ${Math.round(ms / 1000)} s`);
    this.name = "TaskTimeout";
  }
}

/* ---------------------------------------------------------------- one job */

type JobOutcomeLocal = { status: JobStatus; blocked: boolean; unhandled: boolean };

async function runJob(job: JobRow, agent: PipelineAgent, fetcher: PipelineFetcher, log: (m: string) => void): Promise<JobOutcomeLocal | null> {
  if (!(await claimJob(job.id))) return null;
  const attempt = job.attempts + 1;
  const task: AgentTask = {
    jobId: job.id, taskId: taskId(job.phase, job.entity_id, job.source), phase: job.phase, agent: job.agent,
    entityType: job.entity_type, entityId: job.entity_id, source: job.source, attempt,
  };
  const ctrl = new AbortController();
  const ctx: AgentContext = {
    fetcher,
    saveEvidence: async (e) => (await saveEvidence({ source: job.source, entityId: job.entity_id, jobId: job.id, ...e })).path,
    now: () => new Date(),
    signal: ctrl.signal,
    log: (m) => log(`  [${task.taskId}] ${m}`),
  };
  const timeoutMs = agent.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const t0 = Date.now();
  let handoff: HandOff | null = null;
  let errorCode: string | null = null;
  let detail: string | null = null;
  let retriable = false;
  let unhandled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const out = await Promise.race([
      agent.run(task, ctx),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          ctrl.abort();
          rej(new TaskTimeout(timeoutMs));
        }, timeoutMs);
      }),
    ]);
    const parsed = parseHandOff(out, task.taskId);
    if (parsed.ok) handoff = parsed.handoff;
    else {
      errorCode = "contract_violation";
      detail = parsed.error;
    }
  } catch (e) {
    if (e instanceof TaskTimeout) errorCode = "timeout";
    else {
      errorCode = "unhandled_exception";
      unhandled = true;
    }
    detail = e instanceof Error ? e.message : String(e);
    retriable = true;
  } finally {
    clearTimeout(timer);
  }
  const duration = Date.now() - t0;

  let status: JobStatus = "failed";
  let persist: PersistSummary | { tables: string[] } | null = null;
  if (handoff) {
    status = handoff.status;
    errorCode = handoff.error_code;
    if (status === "failed") retriable = true;
    else if (status === "done" || status === "partial" || status === "not_found") {
      const conn = await pool().getConnection();
      try {
        // Sessions already run in UTC (pg-compat sets TimeZone=UTC on connect).
        await conn.beginTransaction();
        persist = agent.persist ? { tables: await agent.persist(handoff, task, conn) } : await persistHandOff(conn, handoff, task);
        await conn.commit();
        if ("errors" in persist && persist.errors.length && status === "done") {
          status = "partial";
          errorCode = "persist_partial";
        }
      } catch (e) {
        await conn.rollback().catch(() => {});
        status = "failed";
        errorCode = "persist_error";
        detail = e instanceof Error ? e.message : String(e);
      } finally {
        conn.release();
      }
    }
  }
  const meta: JobMeta & Record<string, unknown> = {
    dispatched: true, duration_ms: duration, attempt, unhandled,
    fill_rate: handoff ? fillRate(handoff, agent.expectedFields) : null,
    parser_version: agent.parserVersion ?? null, agent_name: agent.name ?? null,
    ...(detail ? { error_detail: detail.slice(0, 2000) } : {}),
    ...(persist ? { persist } : {}),
  };
  const result = { handoff, meta };
  if (status === "failed" && retriable && shouldRetry(attempt)) {
    const at = await scheduleRetry(job.id, attempt, errorCode ?? "failed", result);
    log(`  ${task.taskId}: failed (${errorCode}); retry ${attempt + 1} after ${at.toISOString()}`);
    return { status: "queued", blocked: false, unhandled };
  }
  await finishJob(job.id, status, status === "done" ? null : errorCode, result);
  return { status, blocked: status === "blocked_captcha" || status === "blocked_auth", unhandled };
}

/* ---------------------------------------------------------------- the loop */

export async function runPhase(opts: RunOptions): Promise<RunResult> {
  const def = phaseDef(opts.phase);
  const log = opts.log ?? (() => {});
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? realClock.sleep;
  const dry = !!opts.dryRun;
  const result: RunResult = {
    phase: opts.phase, dryRun: dry, stoppedBy: "complete", message: "", dispatched: 0, gated: {}, wouldRun: {}, reports: [], halted: null,
    entry: { met: false, forced: false, requires: [] }, exit: null, plan: null,
  };

  const stop = await pendingStop();
  if (stop) {
    result.stoppedBy = "stop_pending";
    result.message = `Run halted by the stop rule at phase ${stop.phase} batch ${stop.batchNo}: ${stop.reasons.join("; ")}. Record a human decision (acknowledge the stop) before continuing.`;
    return result;
  }
  const entry = await evaluateEntry(opts.phase);
  result.entry = { met: entry.met, forced: !entry.met && !!opts.forceEntry, requires: entry.requires };
  if (!entry.met && !opts.forceEntry) {
    const missing = entry.requires.filter((r) => !r.met).map((r) => r.phase);
    result.stoppedBy = "entry_not_met";
    result.message = `Phase ${opts.phase} (${def.name}) cannot start: phase ${missing.join(", ")} has not met its exit criteria. Use --force-entry only with a recorded reason.`;
    return result;
  }

  let entityIds: string[] | undefined;
  if (opts.reraIds) {
    result.plan = await planPhase({ phase: opts.phase, reraIds: opts.reraIds, dryRun: dry });
    const valid = opts.reraIds.map((r) => r.trim().toUpperCase()).filter((r) => !result.plan!.rejects.some((x) => x.input.toUpperCase() === r));
    entityIds = [...valid, ...(await promoterIdsOf(valid))];
  }
  if (!dry) {
    const n = await recoverStale();
    if (n) log(`Recovered ${n} job(s) left running by an earlier process.`);
  }

  const access = await loadAccess();
  const fetcher = opts.fetcher ?? new PipelineFetcher();
  const maxTasks = opts.limit ?? Infinity;
  const deadline = opts.deadlineMs != null ? now() + opts.deadlineMs : Infinity;
  const perDomain = Math.min(opts.maxParallelPerDomain ?? MAX_PARALLEL_PER_DOMAIN, MAX_PARALLEL_PER_DOMAIN);
  const circuit = new Set<string>();
  const held = new Set<number>();
  let wallMs = 0;
  let wallTasks = 0;

  const batches = await openBatches(opts.phase);
  if (!batches.length) {
    result.stoppedBy = "no_work";
    result.message = `Phase ${opts.phase} has no open batches. Plan it first.`;
    result.exit = await evaluateExit(opts.phase);
    return result;
  }
  const [[bc]] = await pool().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM pipeline_batches WHERE phase = ?", [opts.phase]);
  const batchesTotal = Number(bc.n);
  let batchesDone = 0;

  for (const batch of batches) {
    if (opts.maxBatches != null && batchesDone >= opts.maxBatches) {
      result.stoppedBy = "max_batches";
      break;
    }
    if (result.dispatched >= maxTasks) {
      result.stoppedBy = "limit";
      break;
    }
    if (now() >= deadline) {
      result.stoppedBy = "deadline";
      break;
    }
    const prior = JSON.parse(batch.stats_json ?? "{}") as { events?: { unhandled_exceptions?: number } };
    const baseUnhandled = prior.events?.unhandled_exceptions ?? 0;
    let runUnhandled = 0;
    let dispatchedHere = 0;
    let gatedHere = 0;
    if (!dry) await markBatchRunning(batch.id);
    log(`Phase ${opts.phase} batch ${batch.batch_no}: starting`);

    for (;;) {
      const jobs = (await queuedJobs(batch.id, { entityIds })).filter((j) => !held.has(j.id) && !circuit.has(j.source));
      if (!jobs.length) {
        const t = dry ? null : await nextRetryAt(batch.id, entityIds);
        if (t != null && opts.waitForRetries && t < deadline) {
          const wait = Math.max(0, t - now()) + 500;
          log(`  waiting ${Math.round(wait / 1000)} s for retries (run_after)…`);
          await sleep(wait);
          continue;
        }
        break;
      }
      const runnable: { job: JobRow; agent: PipelineAgent }[] = [];
      for (const j of jobs) {
        const agent = getAgent(opts.phase, j.source);
        const g = gate(access.get(j.source)?.access ?? null, { source: j.source, agent, env: opts.env });
        if (g.run) {
          runnable.push({ job: j, agent: agent! });
          continue;
        }
        held.add(j.id); // decided for this run
        const label = g.status === "queued" ? "awaiting_adapter" : g.status;
        result.gated[label] = (result.gated[label] ?? 0) + 1;
        if (!dry && !(j.status === g.status && j.error_code === g.errorCode)) {
          await finishJob(j.id, g.status, g.errorCode, { meta: { dispatched: false, gate: g.reason } });
          gatedHere++;
        }
      }
      if (dry) {
        for (const r of runnable) {
          result.wouldRun[r.job.source] = (result.wouldRun[r.job.source] ?? 0) + 1;
          held.add(r.job.id);
        }
        continue;
      }
      const budget = maxTasks - result.dispatched;
      if (budget <= 0 || now() >= deadline) break;
      const take = runnable.slice(0, budget);
      if (!take.length) continue;

      // ≤ perDomain workers per domain, all domains in parallel (≤ GLOBAL_PARALLEL overall).
      const byDomain = new Map<string, { job: JobRow; agent: PipelineAgent }[]>();
      for (const t of take) {
        const d = access.get(t.job.source)?.domain ?? `source:${t.job.source}`;
        byDomain.set(d, [...(byDomain.get(d) ?? []), t]);
      }
      let active = 0;
      const t0 = now();
      let ran = 0;
      await Promise.all(
        [...byDomain.values()].flatMap((queue) =>
          Array.from({ length: Math.min(perDomain, queue.length) }, async () => {
            for (;;) {
              if (now() >= deadline) return;
              const next = queue.shift();
              if (!next) return;
              if (circuit.has(next.job.source)) continue;
              while (active >= GLOBAL_PARALLEL) await sleep(50);
              active++;
              try {
                const o = await runJob(next.job, next.agent, fetcher, log);
                if (!o) continue;
                ran++;
                result.dispatched++;
                dispatchedHere++;
                if (o.unhandled) runUnhandled++;
                if (o.blocked && !circuit.has(next.job.source)) {
                  circuit.add(next.job.source);
                  log(`  ${next.job.source} returned ${o.status}: no more tasks for this source in this run (rule 6). Consider updating source_registry.`);
                }
              } finally {
                active--;
              }
            }
          }),
        ),
      );
      wallMs += now() - t0;
      wallTasks += ran;
      // Jobs not reached (deadline) stay queued.
      if (result.dispatched >= maxTasks || now() >= deadline) break;
    }

    if (dry) continue;
    const rows = await batchJobsWithResults(batch.id);
    const stats = computeBatchStats(rows.map((r) => ({ source: r.source, status: r.status, error_code: r.error_code, attempts: r.attempts, meta: parseMeta(r.result_json) })));
    const events = { unhandled_exceptions: baseUnhandled + runUnhandled };
    const open = rows.filter((r) => r.status === "running" || (r.status === "queued" && r.error_code !== "no_agent_registered")).length;
    const touched = dispatchedHere + gatedHere > 0;
    const rem = await phaseRemaining(opts.phase);
    const perTask = wallTasks ? wallMs / wallTasks / 1000 : stats.avg_seconds_per_task;
    const report: ProgressReport = {
      phase: opts.phase, batchId: batch.id, batchNo: batch.batch_no, batchesTotal, final: open === 0, stats,
      remainingTasks: rem.runnable, awaitingAdapter: rem.awaiting, etaSeconds: perTask != null ? rem.runnable * perTask : null,
      stop: { halt: false, reasons: [] },
    };
    if (open === 0 && (batch.status !== "done" || dispatchedHere > 0)) {
      report.stop = evaluateStopRule(stats, await previousSourceStats(opts.phase, batch.id));
      const patch: Record<string, unknown> = { final: stats, events, progress: null, run: { actor: opts.actor ?? null, entry_forced: result.entry.forced, adapters: adapterLabels(opts.phase) } };
      if (report.stop.halt) patch.stop = { reasons: report.stop.reasons, at: new Date().toISOString() };
      await checkpointBatch(batch.id, patch, report.stop.halt ? "stopped" : "done");
    } else if (touched) {
      await checkpointBatch(batch.id, { progress: stats, events });
    } else {
      continue;
    }
    batchesDone++;
    result.reports.push(report);
    opts.onReport?.(report, formatProgress(report));
    if (report.stop.halt) {
      result.halted = report.stop;
      result.stoppedBy = "halted";
      result.message = `Stopped after phase ${opts.phase} batch ${batch.batch_no}: ${report.stop.reasons.join("; ")}. A human decision is needed (acknowledge the stop in /admin/pipeline or with --ack-stop).`;
      return result;
    }
    if (open > 0) {
      result.stoppedBy = result.dispatched >= maxTasks ? "limit" : now() >= deadline ? "deadline" : "complete";
      if (result.stoppedBy !== "complete") break;
    }
  }

  result.exit = dry ? null : await evaluateExit(opts.phase);
  if (!result.message) {
    const g = Object.entries(result.gated).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
    result.message = dry
      ? `Dry run: would dispatch ${Object.values(result.wouldRun).reduce((a, b) => a + b, 0)} task(s); gate decisions: ${g}.`
      : `Dispatched ${result.dispatched} task(s); gate decisions: ${g}. Stopped by: ${result.stoppedBy}. Exit criteria ${result.exit?.met ? "met" : "not met"}.`;
  }
  return result;
}
