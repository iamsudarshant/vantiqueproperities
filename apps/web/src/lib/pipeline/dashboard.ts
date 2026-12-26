import "server-only";
/** Read model for /admin/pipeline. */
import type { RowDataPacket } from "@/lib/pg-compat";
import { Where, type ParsedFilters } from "../admin-filters";
import { pool, query } from "../db";
import { listAgents } from "./agent";
import { loadAdapters } from "./adapters";
import { evaluateEntry, evaluateExit, type ExitResult } from "./exit";
import { pendingStop, type StopState } from "./orchestrator";
import { PHASES } from "./phases";
import type { BatchStats } from "./stats";

export type PhaseCard = {
  phase: number;
  name: string;
  exitSummary: string;
  requires: readonly number[];
  jobs: Record<string, number>;
  total: number;
  batches: Record<string, number>;
  entryMet: boolean;
  exit: ExitResult;
  adapters: string[];
};

export type SourceRow = { code: string; name: string; agent: string; access: string; notes: string | null; jobs: Record<string, number>; adapterPhases: number[] };
export type BatchSummary = { id: number; phase: number; batchNo: number; size: number; status: string; startedAt: string | null; finishedAt: string | null; stats: BatchStats | null; progress: BatchStats | null; stop: { reasons: string[]; acknowledged_at?: string; decision_note?: string } | null };

export type Dashboard = {
  phases: PhaseCard[];
  sources: SourceRow[];
  batches: BatchSummary[];
  stop: StopState | null;
  manualBySource: { source: string; status: string; n: number }[];
  openConflicts: number;
  manualTotal: number;
};

export async function loadDashboard(): Promise<Dashboard> {
  await loadAdapters();
  const [jobRows] = await pool().query<RowDataPacket[]>("SELECT phase, source, status, COUNT(*) AS n FROM pipeline_jobs GROUP BY phase, source, status");
  const [batchRows] = await pool().query<RowDataPacket[]>("SELECT phase, status, COUNT(*) AS n FROM pipeline_batches GROUP BY phase, status");
  const [srcRows] = await pool().query<RowDataPacket[]>("SELECT code, name, agent, access, notes FROM source_registry ORDER BY agent, code");
  const [recent] = await pool().query<RowDataPacket[]>("SELECT * FROM pipeline_batches ORDER BY COALESCE(finished_at, started_at, '9999-12-31') DESC, id DESC LIMIT 10");
  const [[conf]] = await pool().query<RowDataPacket[]>("SELECT COUNT(*) AS n FROM conflict_log WHERE resolution IS NULL OR resolution = 'manual'");
  const agents = listAgents();

  const phases: PhaseCard[] = [];
  for (const p of PHASES) {
    const jobs: Record<string, number> = {};
    let total = 0;
    for (const r of jobRows.filter((r) => Number(r.phase) === p.phase)) {
      jobs[r.status] = (jobs[r.status] ?? 0) + Number(r.n);
      total += Number(r.n);
    }
    const batches: Record<string, number> = {};
    for (const r of batchRows.filter((r) => Number(r.phase) === p.phase)) batches[r.status] = Number(r.n);
    const [entry, exit] = await Promise.all([evaluateEntry(p.phase), evaluateExit(p.phase)]);
    phases.push({
      phase: p.phase, name: p.name, exitSummary: p.exitSummary, requires: p.requires, jobs, total, batches, entryMet: entry.met, exit,
      adapters: agents.filter((a) => a.phase === p.phase).map((a) => `${a.agent.code} · ${a.source}`),
    });
  }

  const sources: SourceRow[] = srcRows.map((s) => {
    const jobs: Record<string, number> = {};
    for (const r of jobRows.filter((r) => r.source === s.code)) jobs[r.status] = (jobs[r.status] ?? 0) + Number(r.n);
    return {
      code: s.code, name: s.name, agent: s.agent, access: s.access, notes: s.notes, jobs,
      adapterPhases: agents.filter((a) => a.source === s.code).map((a) => a.phase).sort(),
    };
  });

  const batches: BatchSummary[] = recent.map(toBatchSummary);

  const manualBySource = jobRows
    .filter((r) => ["manual_queue", "blocked_captcha", "blocked_auth"].includes(r.status))
    .reduce<{ source: string; status: string; n: number }[]>((acc, r) => {
      const hit = acc.find((a) => a.source === r.source && a.status === r.status);
      if (hit) hit.n += Number(r.n);
      else acc.push({ source: r.source, status: r.status, n: Number(r.n) });
      return acc;
    }, [])
    .sort((a, b) => b.n - a.n);

  return {
    phases, sources, batches, stop: await pendingStop(), manualBySource, openConflicts: Number(conf.n),
    manualTotal: manualBySource.reduce((s, r) => s + r.n, 0),
  };
}

function toBatchSummary(b: RowDataPacket): BatchSummary {
  const s = JSON.parse(b.stats_json ?? "{}") as { final?: BatchStats; progress?: BatchStats | null; stop?: BatchSummary["stop"] };
  return {
    id: Number(b.id), phase: Number(b.phase), batchNo: Number(b.batch_no), size: Number(b.size), status: b.status,
    startedAt: b.started_at, finishedAt: b.finished_at, stats: s.final ?? null, progress: s.progress ?? null, stop: s.stop ?? null,
  };
}

export const BATCH_STATUSES = ["planned", "running", "done", "stopped"] as const;
const BATCH_SORTS: Record<string, string> = { finished: "COALESCE(finished_at, started_at, '9999-12-31')", phase: "phase", size: "size", id: "id" };

/** Filtered, paginated batches (Admin → Pipeline "Recent batches" filter bar). */
export async function listBatches(f: ParsedFilters, size = 20): Promise<{ rows: BatchSummary[]; total: number }> {
  const w = new Where();
  w.addIf(f.sel.phase, "phase = ?", Number(f.sel.phase));
  w.addIf(f.sel.status, "status = ?", f.sel.status);
  w.search(["CAST(id AS CHAR)", "CAST(batch_no AS CHAR)", "stats_json"], f.q);
  w.dateRange("COALESCE(finished_at, started_at)", f.from, f.to);
  const col = (f.sort && BATCH_SORTS[f.sort]) || BATCH_SORTS.finished;
  const [[{ n }], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM pipeline_batches WHERE ${w.sql}`, w.params),
    query<RowDataPacket>(
      `SELECT * FROM pipeline_batches WHERE ${w.sql} ORDER BY ${col} ${f.dir === "asc" ? "ASC" : "DESC"}, id DESC LIMIT ? OFFSET ?`,
      [...w.params, size, (f.page - 1) * size],
    ),
  ]);
  return { rows: rows.map(toBatchSummary), total: Number(n) };
}

export const SOURCE_ACCESS = ["automated", "manual_only", "licensed_only", "blocked_captcha", "blocked_auth", "policy_excluded"] as const;

/** Source codes matching the "Source registry" filter bar, or null when no filter is set. */
export async function filterSourceCodes(f: ParsedFilters): Promise<Set<string> | null> {
  if (!f.sel.access && !f.sel.agent) return null;
  const w = new Where();
  w.addIf(f.sel.access, "access = ?", f.sel.access);
  w.addIf(f.sel.agent, "agent = ?", f.sel.agent);
  const rows = await query<{ code: string }>(`SELECT code FROM source_registry WHERE ${w.sql}`, w.params);
  return new Set(rows.map((r) => r.code));
}
