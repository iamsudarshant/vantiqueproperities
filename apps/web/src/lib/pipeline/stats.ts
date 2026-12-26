/**
 * Batch statistics, the stop rule and progress reports (spec → PROGRESS REPORTING). Pure.
 *
 * Stop rule: halt and ask for a human decision if
 *   - any source's failure rate (failed ÷ tasks dispatched to its adapter) is above 20% in two consecutive
 *     batches in which that source ran, or
 *   - a source's parser fill rate drops by more than 10 percentage points from its previous batch
 *     (a layout change on the source).
 */
import type { JobStatus } from "./agent";

export const STOP_FAILURE_RATE = 0.2;
export const STOP_FILL_DROP = 0.1;

export type JobMeta = {
  dispatched?: boolean;
  duration_ms?: number;
  fill_rate?: number | null;
  unhandled?: boolean;
  gate?: string;
  parser_version?: string | null;
};

export type JobOutcome = { source: string; status: JobStatus; error_code: string | null; attempts: number; meta: JobMeta | null };

export type SourceStats = {
  total: number;
  dispatched: number;
  done: number;
  partial: number;
  not_found: number;
  failed: number;
  blocked: number;
  manual: number;
  skipped: number;
  awaiting_adapter: number;
  failure_rate: number | null;
  fill_rate: number | null;
  avg_seconds: number | null;
};

export type BatchStats = {
  total: number;
  by_status: Record<string, number>;
  dispatched: number;
  completed: number;
  failed_by_error: Record<string, number>;
  blocked_by_source: Record<string, number>;
  manual_by_source: Record<string, number>;
  skipped_by_source: Record<string, number>;
  awaiting_adapter_by_source: Record<string, number>;
  per_source: Record<string, SourceStats>;
  avg_seconds_per_task: number | null;
  unhandled_exceptions: number;
  top_errors: { code: string; count: number; fix: string }[];
};

export const FIX_HINTS: Record<string, string> = {
  no_agent_registered: "Register an adapter for this source (docs/PIPELINE.md → How to write an adapter); held jobs run on the next pass.",
  manual_only: "Capture manually (e.g. /admin/rera/{rera_no}) or obtain an official data release; export the manual queue.",
  licensed_no_credential: "Set the licensed provider credential env var (PIPELINE_CREDENTIAL_<SOURCE>) or capture manually.",
  source_blocked_captcha: "CAPTCHA-gated: manual review or a licensed data provider. Never bypass.",
  source_blocked_auth: "Login-gated: manual review or a licensed data provider.",
  policy_excluded: "Excluded by terms of use; only a licensed feed may be imported.",
  source_not_registered: "Add the source to source_registry with an access decision before planning it.",
  contract_violation: "Fix the adapter's hand-off (see the validation message in result_json).",
  unhandled_exception: "Adapter threw; catch errors and return status 'failed' with an error_code.",
  timeout: "Task exceeded its timeout; lower per-task work or raise the adapter's timeoutMs.",
  persist_error: "A value violated a database constraint; fix the parser's units or format.",
  http_429: "The source is rate-limiting us; widen the interval for this domain.",
  http_5xx: "The source is failing; retry later.",
  robots_disallowed: "robots.txt disallows this path; the source cannot be automated.",
  NO_PUBLIC_API: "No public API: capture manually or use an official release.",
};

const BLOCKED = new Set(["blocked_captcha", "blocked_auth"]);
const inc = (m: Record<string, number>, k: string, n = 1) => ((m[k] = (m[k] ?? 0) + n), m);
const round = (n: number, d = 3) => Math.round(n * 10 ** d) / 10 ** d;

export function computeBatchStats(jobs: readonly JobOutcome[]): BatchStats {
  const s: BatchStats = {
    total: jobs.length, by_status: {}, dispatched: 0, completed: 0, failed_by_error: {}, blocked_by_source: {}, manual_by_source: {},
    skipped_by_source: {}, awaiting_adapter_by_source: {}, per_source: {}, avg_seconds_per_task: null, unhandled_exceptions: 0, top_errors: [],
  };
  let durSum = 0;
  let durN = 0;
  const srcDur: Record<string, [number, number]> = {};
  const srcFill: Record<string, [number, number]> = {};
  for (const j of jobs) {
    inc(s.by_status, j.status);
    const ps = (s.per_source[j.source] ??= {
      total: 0, dispatched: 0, done: 0, partial: 0, not_found: 0, failed: 0, blocked: 0, manual: 0, skipped: 0, awaiting_adapter: 0,
      failure_rate: null, fill_rate: null, avg_seconds: null,
    });
    ps.total++;
    const dispatched = !!j.meta?.dispatched && j.status !== "queued" && j.status !== "running";
    if (dispatched) {
      s.dispatched++;
      ps.dispatched++;
    }
    if (j.meta?.unhandled) s.unhandled_exceptions++;
    if (j.status === "done" || j.status === "partial" || j.status === "not_found") {
      s.completed++;
      ps[j.status]++;
    } else if (j.status === "failed") {
      ps.failed++;
      inc(s.failed_by_error, j.error_code ?? "unknown");
    } else if (BLOCKED.has(j.status)) {
      ps.blocked++;
      inc(s.blocked_by_source, j.source);
    } else if (j.status === "manual_queue") {
      ps.manual++;
      inc(s.manual_by_source, j.source);
    } else if (j.status === "skipped_policy") {
      ps.skipped++;
      inc(s.skipped_by_source, j.source);
    } else if (j.status === "queued" && j.error_code === "no_agent_registered") {
      ps.awaiting_adapter++;
      inc(s.awaiting_adapter_by_source, j.source);
    }
    if (dispatched && typeof j.meta?.duration_ms === "number") {
      durSum += j.meta.duration_ms;
      durN++;
      const d = (srcDur[j.source] ??= [0, 0]);
      d[0] += j.meta.duration_ms;
      d[1]++;
    }
    if ((j.status === "done" || j.status === "partial") && typeof j.meta?.fill_rate === "number") {
      const f = (srcFill[j.source] ??= [0, 0]);
      f[0] += j.meta.fill_rate;
      f[1]++;
    }
  }
  for (const [src, ps] of Object.entries(s.per_source)) {
    ps.failure_rate = ps.dispatched ? round(ps.failed / ps.dispatched) : null;
    ps.fill_rate = srcFill[src] ? round(srcFill[src][0] / srcFill[src][1]) : null;
    ps.avg_seconds = srcDur[src] ? round(srcDur[src][0] / srcDur[src][1] / 1000, 2) : null;
  }
  s.avg_seconds_per_task = durN ? round(durSum / durN / 1000, 2) : null;
  // Recurring errors across every non-success outcome (gate reasons included: they are what blocks progress).
  const errs: Record<string, number> = {};
  for (const j of jobs) if (j.error_code && j.status !== "done") inc(errs, j.error_code);
  s.top_errors = Object.entries(errs)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([code, count]) => ({ code, count, fix: FIX_HINTS[code] ?? "Inspect result_json of the failed jobs and fix the adapter." }));
  return s;
}

export type StopDecision = { halt: boolean; reasons: string[] };

/** `previous` = per-source stats of the most recent earlier batch (same phase) in which each source ran. */
export function evaluateStopRule(current: BatchStats, previous: Readonly<Record<string, SourceStats | undefined>>): StopDecision {
  const reasons: string[] = [];
  for (const [src, cur] of Object.entries(current.per_source)) {
    const prev = previous[src];
    if (cur.failure_rate != null && cur.failure_rate > STOP_FAILURE_RATE && prev?.failure_rate != null && prev.failure_rate > STOP_FAILURE_RATE) {
      reasons.push(`${src}: failure rate ${pct(cur.failure_rate)} (previous batch ${pct(prev.failure_rate)}) is above ${pct(STOP_FAILURE_RATE)} for two consecutive batches`);
    }
    if (cur.fill_rate != null && prev?.fill_rate != null && prev.fill_rate - cur.fill_rate > STOP_FILL_DROP) {
      reasons.push(`${src}: parser fill rate fell from ${pct(prev.fill_rate)} to ${pct(cur.fill_rate)} (more than ${pct(STOP_FILL_DROP)} points); the source layout may have changed`);
    }
  }
  return { halt: reasons.length > 0, reasons };
}

export function pct(n: number | null | undefined): string {
  return n == null ? "n/a" : `${Math.round(n * 1000) / 10}%`;
}

export function formatDuration(sec: number | null): string {
  if (sec == null || !Number.isFinite(sec)) return "n/a";
  if (sec < 90) return `${Math.round(sec)} s`;
  if (sec < 5400) return `${Math.round(sec / 60)} min`;
  if (sec < 172_800) return `${Math.round((sec / 3600) * 10) / 10} h`;
  return `${Math.round((sec / 86_400) * 10) / 10} days`;
}

export type ProgressReport = {
  phase: number;
  batchId: number;
  batchNo: number;
  batchesTotal: number;
  final: boolean;
  stats: BatchStats;
  remainingTasks: number;
  awaitingAdapter: number;
  etaSeconds: number | null;
  stop: StopDecision;
};

const fmtMap = (m: Record<string, number>) => {
  const e = Object.entries(m).sort((a, b) => b[1] - a[1]);
  return e.length ? e.map(([k, v]) => `${k} ${v}`).join(", ") : "none";
};

export function formatProgress(r: ProgressReport): string {
  const s = r.stats;
  const lines = [
    `Phase ${r.phase} · batch ${r.batchNo}/${r.batchesTotal}${r.final ? "" : " (in progress)"}: ${s.total} task(s)`,
    `  completed (done/partial/not_found): ${s.completed}   dispatched to adapters: ${s.dispatched}`,
    `  failed by error_code: ${fmtMap(s.failed_by_error)}`,
    `  blocked by source: ${fmtMap(s.blocked_by_source)}`,
    `  manual queue by source: ${fmtMap(s.manual_by_source)}`,
    `  skipped (policy) by source: ${fmtMap(s.skipped_by_source)}`,
    `  awaiting an adapter by source: ${fmtMap(s.awaiting_adapter_by_source)}`,
    `  average seconds per task: ${s.avg_seconds_per_task ?? "n/a (no adapter ran)"}`,
    `  remaining runnable tasks in phase: ${r.remainingTasks} (plus ${r.awaitingAdapter} awaiting an adapter); ETA ${formatDuration(r.etaSeconds)}`,
    `  top errors: ${s.top_errors.length ? s.top_errors.map((e) => `${e.code} ×${e.count} → ${e.fix}`).join(" | ") : "none"}`,
  ];
  if (r.stop.halt) lines.push(`  STOP: ${r.stop.reasons.join("; ")}. A human decision is needed before the run continues.`);
  return lines.join("\n");
}
