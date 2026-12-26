import "server-only";
/**
 * Job queue on pipeline_jobs / pipeline_batches. Single-writer by design (one orchestrator process at a
 * time); claims use a conditional UPDATE so a second process cannot run the same job twice.
 */
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import type { AgentCode, EntityType, JobStatus } from "./agent";
import { MAX_ATTEMPTS } from "./phases";

export type JobRow = {
  id: number;
  phase: number;
  agent: AgentCode;
  entity_type: EntityType;
  entity_id: string;
  source: string;
  batch_id: number | null;
  status: JobStatus;
  attempts: number;
  error_code: string | null;
  run_after: string | null;
  started_at: string | null;
  finished_at: string | null;
};

export type BatchRow = {
  id: number;
  phase: number;
  batch_no: number;
  size: number;
  status: "planned" | "running" | "done" | "stopped";
  stats_json: string | null;
  started_at: string | null;
  finished_at: string | null;
};

const JOB_COLS = "id, phase, agent, entity_type, entity_id, source, batch_id, status, attempts, error_code, run_after, started_at, finished_at";

/** Retry delay after the n-th failed attempt: 1 min, 2 min, 4 min… (capped at 30 min). */
export function backoffMs(attempts: number): number {
  return Math.min(60_000 * 2 ** Math.max(0, attempts - 1), 30 * 60_000);
}

export function shouldRetry(attempts: number): boolean {
  return attempts < MAX_ATTEMPTS;
}

const utc = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

export async function getBatch(id: number): Promise<BatchRow | null> {
  const [rows] = await pool().query<RowDataPacket[]>("SELECT * FROM pipeline_batches WHERE id = ?", [id]);
  return (rows[0] as BatchRow) ?? null;
}

/** Batches of a phase that still have work: planned/running, or holding queued jobs (e.g. waiting for an adapter). */
export async function openBatches(phase: number): Promise<BatchRow[]> {
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT b.* FROM pipeline_batches b
     WHERE b.phase = ? AND (b.status IN ('planned','running')
       OR EXISTS (SELECT 1 FROM pipeline_jobs j WHERE j.batch_id = b.id AND j.status IN ('queued','running')))
     ORDER BY b.batch_no`,
    [phase],
  );
  return rows as BatchRow[];
}

/** Queued jobs of a batch (due now, or all when `includeFuture`), optionally restricted to some entities. */
export async function queuedJobs(batchId: number, opts: { entityIds?: readonly string[]; includeFuture?: boolean } = {}): Promise<JobRow[]> {
  const params: unknown[] = [batchId];
  let where = "batch_id = ? AND status = 'queued'";
  if (!opts.includeFuture) where += " AND (run_after IS NULL OR run_after <= UTC_TIMESTAMP())";
  if (opts.entityIds) {
    if (!opts.entityIds.length) return [];
    where += " AND entity_id IN (?)";
    params.push(opts.entityIds);
  }
  const [rows] = await pool().query<RowDataPacket[]>(`SELECT ${JOB_COLS} FROM pipeline_jobs WHERE ${where} ORDER BY id`, params);
  return rows as JobRow[];
}

/** Earliest run_after among queued retries of a batch (UTC ms), or null. */
export async function nextRetryAt(batchId: number, entityIds?: readonly string[]): Promise<number | null> {
  const params: unknown[] = [batchId];
  let extra = "";
  if (entityIds) {
    if (!entityIds.length) return null;
    extra = " AND entity_id IN (?)";
    params.push(entityIds);
  }
  const [[r]] = await pool().query<RowDataPacket[]>(
    `SELECT MIN(run_after) AS t FROM pipeline_jobs WHERE batch_id = ? AND status = 'queued' AND run_after > UTC_TIMESTAMP()${extra}`,
    params,
  );
  return r.t ? Date.parse(`${String(r.t).replace(" ", "T")}Z`) : null;
}

/** Claim a queued job: status running, attempts + 1. Returns false if someone else took it. */
export async function claimJob(id: number): Promise<boolean> {
  const [r] = await pool().query<ResultSetHeader>(
    "UPDATE pipeline_jobs SET status = 'running', attempts = attempts + 1, started_at = UTC_TIMESTAMP(), finished_at = NULL WHERE id = ? AND status = 'queued'",
    [id],
  );
  return r.affectedRows === 1;
}

/** Terminal status (or a gate decision). `result` is stored as result_json. */
export async function finishJob(id: number, status: JobStatus, errorCode: string | null, result: unknown): Promise<void> {
  await pool().query(
    `UPDATE pipeline_jobs SET status = ?, error_code = ?, result_json = ?, run_after = NULL,
       finished_at = IF(? IN ('queued','running'), NULL, UTC_TIMESTAMP()) WHERE id = ?`,
    [status, errorCode, result == null ? null : JSON.stringify(result), status, id],
  );
}

/** Back to the queue with exponential backoff (run_after). */
export async function scheduleRetry(id: number, attempts: number, errorCode: string, result: unknown, now = new Date()): Promise<Date> {
  const at = new Date(now.getTime() + backoffMs(attempts));
  await pool().query(
    "UPDATE pipeline_jobs SET status = 'queued', error_code = ?, result_json = ?, run_after = ?, finished_at = NULL WHERE id = ?",
    [errorCode, JSON.stringify(result), utc(at), id],
  );
  return at;
}

/** Jobs left 'running' by a crashed process are re-queued (their attempt still counts). */
export async function recoverStale(minutes = 15): Promise<number> {
  const [r] = await pool().query<ResultSetHeader>(
    "UPDATE pipeline_jobs SET status = 'queued', error_code = 'stale_running_recovered' WHERE status = 'running' AND started_at < UTC_TIMESTAMP() - INTERVAL ? MINUTE",
    [minutes],
  );
  return r.affectedRows;
}

/** Re-run a subset (spec: "re-run failed subset only"): failed (or given statuses) → queued, attempts reset. */
export async function requeue(phase: number, statuses: readonly JobStatus[] = ["failed"], sources?: readonly string[]): Promise<number> {
  const params: unknown[] = [phase, statuses];
  let extra = "";
  if (sources?.length) {
    extra = " AND source IN (?)";
    params.push(sources);
  }
  const [r] = await pool().query<ResultSetHeader>(
    `UPDATE pipeline_jobs SET status = 'queued', attempts = 0, run_after = NULL, finished_at = NULL WHERE phase = ? AND status IN (?)${extra}`,
    params,
  );
  if (r.affectedRows) {
    await pool().query(
      "UPDATE pipeline_batches b SET b.status = 'running' WHERE b.phase = ? AND b.status = 'done' AND EXISTS (SELECT 1 FROM pipeline_jobs j WHERE j.batch_id = b.id AND j.status = 'queued')",
      [phase],
    );
  }
  return r.affectedRows;
}

export async function markBatchRunning(id: number): Promise<void> {
  await pool().query(
    "UPDATE pipeline_batches SET status = 'running', started_at = COALESCE(started_at, UTC_TIMESTAMP()), finished_at = NULL WHERE id = ? AND status <> 'stopped'",
    [id],
  );
}

/** Merge keys into stats_json (checkpoint). */
export async function checkpointBatch(id: number, patch: Record<string, unknown>, status?: BatchRow["status"]): Promise<void> {
  const b = await getBatch(id);
  const cur = b?.stats_json ? (JSON.parse(b.stats_json) as Record<string, unknown>) : {};
  const next = { ...cur, ...patch };
  await pool().query(
    `UPDATE pipeline_batches SET stats_json = ?${status ? ", status = ?" : ""}${status === "done" || status === "stopped" ? ", finished_at = UTC_TIMESTAMP()" : ""} WHERE id = ?`,
    status ? [JSON.stringify(next), status, id] : [JSON.stringify(next), id],
  );
}

/** All jobs of a batch with their result_json (for statistics). */
export async function batchJobsWithResults(batchId: number): Promise<(JobRow & { result_json: string | null })[]> {
  const [rows] = await pool().query<RowDataPacket[]>(`SELECT ${JOB_COLS}, result_json FROM pipeline_jobs WHERE batch_id = ?`, [batchId]);
  return rows as (JobRow & { result_json: string | null })[];
}
