import "server-only";
import { pool, query } from "../db";
import type { MonitorReport, QueryFn } from "./checks";
import type { Status } from "./evaluate";

/** QueryFn over the shared app pool (used by the admin "Run checks now" action). */
export const poolQuery: QueryFn = async <T,>(sql: string, params: unknown[] = []) => (await pool().query(sql, params))[0] as T[];

export type RunRow = {
  id: number;
  started_at: string;
  trigger_source: string;
  overall: Status;
  ok_count: number;
  warn_count: number;
  fail_count: number;
  pins_count: number | null;
  quality_mean: number | null;
  overpass_up: string | null;
};

export async function latestRun(): Promise<{ row: RunRow; report: MonitorReport } | null> {
  const [r] = await query<RunRow & { report_json: string }>(
    `SELECT id, started_at, trigger_source, overall, ok_count, warn_count, fail_count, pins_count, quality_mean, overpass_up, report_json
     FROM monitor_runs ORDER BY id DESC LIMIT 1`,
  );
  if (!r) return null;
  const { report_json, ...row } = r;
  try {
    return { row, report: JSON.parse(report_json) as MonitorReport };
  } catch {
    return null;
  }
}

/** Recent runs, oldest first (for trend charts). */
export async function recentRuns(limit = 96): Promise<RunRow[]> {
  const rows = await query<RunRow>(
    `SELECT id, started_at, trigger_source, overall, ok_count, warn_count, fail_count, pins_count, quality_mean, overpass_up
     FROM monitor_runs ORDER BY id DESC LIMIT ?`, [limit],
  );
  return rows.reverse().map((r) => ({
    ...r,
    pins_count: r.pins_count == null ? null : Number(r.pins_count),
    quality_mean: r.quality_mean == null ? null : Number(r.quality_mean),
  }));
}

/** Seconds since the most recent run started (any trigger), or null when there is none. */
export async function secondsSinceLastRun(): Promise<number | null> {
  const [r] = await query<{ s: number | null }>("SELECT TIMESTAMPDIFF(SECOND, MAX(started_at), UTC_TIMESTAMP()) AS s FROM monitor_runs");
  return r?.s == null ? null : Number(r.s);
}
