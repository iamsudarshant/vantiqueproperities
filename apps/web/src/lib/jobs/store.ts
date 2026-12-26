import "server-only";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { execute, pool, query } from "../db";
import { Where, type ParsedFilters } from "../admin-filters";
import { jobDef, resolveJob, type JobKind } from "./kinds";

export type JobRow = {
  id: number; kind: string; status: "queued" | "running" | "done" | "failed"; argsJson: string | null; createdAt: string;
  startedAt: string | null; finishedAt: string | null; exitCode: number | null; logTail: string | null; requestedBy: string | null;
};

function pidAlive(pid: number | null): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Queue a job and spawn the detached runner. One queued/running job per kind (admin_job_locks primary key);
 * a stale lock (runner gone, or older than the kind's max runtime) is taken over and its job marked failed.
 */
export async function startJob(kindRaw: unknown, rawParams: unknown, userId: number): Promise<{ id: number; kind: JobKind }> {
  const { kind, params } = resolveJob(kindRaw, rawParams);
  const def = jobDef(kind);
  const conn: PoolConnection = await pool().getConnection();
  let id: number;
  try {
    await conn.beginTransaction();
    const [[lock]] = await conn.query<RowDataPacket[]>(
      `SELECT l.job_id, j.status, j.pid, TIMESTAMPDIFF(MINUTE, l.locked_at, UTC_TIMESTAMP()) age_min
         FROM admin_job_locks l LEFT JOIN admin_jobs j ON j.id = l.job_id WHERE l.kind = ? FOR UPDATE`,
      [kind],
    );
    if (lock) {
      const active = lock.status === "queued" || lock.status === "running";
      const runnerGone = lock.status === "running" && !pidAlive(lock.pid == null ? null : Number(lock.pid));
      const queuedTooLong = lock.status === "queued" && Number(lock.age_min) >= 5;
      const stale = !active || runnerGone || queuedTooLong || Number(lock.age_min) >= def.maxMinutes;
      if (!stale) throw new Error(`“${def.label}” is already ${lock.status} (job #${lock.job_id}).`);
      if (active) {
        await conn.query(
          "UPDATE admin_jobs SET status = 'failed', finished_at = UTC_TIMESTAMP(), log_tail = CONCAT(COALESCE(log_tail, ''), '\n[runner] lock taken over: runner no longer running') WHERE id = ?",
          [lock.job_id],
        );
      }
      await conn.query("DELETE FROM admin_job_locks WHERE kind = ?", [kind]);
    }
    const [res] = await conn.query<import("@/lib/pg-compat").ResultSetHeader>(
      "INSERT INTO admin_jobs (kind, args_json, status, requested_by) VALUES (?, ?, 'queued', ?)",
      [kind, JSON.stringify(params), userId],
    );
    id = res.insertId;
    await conn.query("INSERT INTO admin_job_locks (kind, job_id) VALUES (?, ?)", [kind, id]);
    await conn.query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'job.start', 'admin_job', ?, ?)", [
      userId, String(id), JSON.stringify({ kind, params }),
    ]);
    await conn.commit();
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }

  try {
    spawnRunner(id);
  } catch (e) {
    await execute("UPDATE admin_jobs SET status = 'failed', finished_at = UTC_TIMESTAMP(), log_tail = ? WHERE id = ?", [
      `[runner] could not start: ${e instanceof Error ? e.message : String(e)}`, id,
    ]);
    await execute("DELETE FROM admin_job_locks WHERE job_id = ?", [id]);
    throw new Error("The job could not be started. See the job log.");
  }
  return { id, kind };
}

function spawnRunner(jobId: number) {
  const root = process.cwd();
  const cli = path.join(root, "node_modules", "tsx", "dist", "cli.mjs");
  const script = path.join(root, "scripts", "run-admin-job.ts");
  if (!existsSync(cli) || !existsSync(script)) throw new Error("job runner not found");
  const args = [cli];
  if (existsSync(path.join(root, ".env.local"))) args.push("--env-file=.env.local");
  args.push(script, String(jobId));
  const child = spawn(process.execPath, args, {
    cwd: root, detached: true, stdio: "ignore", windowsHide: true, env: { ...process.env, NODE_OPTIONS: "" },
  });
  child.unref();
}

const mapRow = (r: RowDataPacket): JobRow => ({
  id: Number(r.id), kind: r.kind, status: r.status, argsJson: r.args_json, createdAt: String(r.created_at), startedAt: r.started_at,
  finishedAt: r.finished_at, exitCode: r.exit_code == null ? null : Number(r.exit_code), logTail: r.log_tail ?? null, requestedBy: r.requested_by_label ?? null,
});

/** Latest job per kind (for the status chips). Missing table -> empty (migration 026 not applied yet). */
export async function latestJobs(kinds: readonly string[]): Promise<Record<string, JobRow>> {
  if (!kinds.length) return {};
  try {
    const rows = await query<RowDataPacket>(
      `SELECT j.id, j.kind, j.status, j.args_json, j.created_at, j.started_at, j.finished_at, j.exit_code, NULL log_tail, COALESCE(u.email, u.phone) requested_by_label
         FROM admin_jobs j LEFT JOIN users u ON u.id = j.requested_by
        WHERE j.id IN (SELECT MAX(id) FROM admin_jobs WHERE kind IN (${kinds.map(() => "?").join(",")}) GROUP BY kind)`,
      [...kinds],
    );
    return Object.fromEntries(rows.map((r) => [r.kind, mapRow(r)]));
  } catch {
    return {};
  }
}

export const JOB_SORTS = { created: "j.id", started: "j.started_at", finished: "j.finished_at", kind: "j.kind" } as const;

export async function listJobs(f: ParsedFilters, size = 50): Promise<{ rows: JobRow[]; total: number }> {
  const w = new Where();
  w.addIf(f.sel.kind, "j.kind = ?", f.sel.kind);
  w.addIf(f.sel.status, "j.status = ?", f.sel.status);
  w.search(["j.kind", "u.email", "u.phone", "CAST(j.id AS CHAR)"], f.q);
  w.dateRange("j.created_at", f.from, f.to);
  const col = JOB_SORTS[(f.sort ?? "created") as keyof typeof JOB_SORTS] ?? "j.id";
  const [[{ n }], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM admin_jobs j LEFT JOIN users u ON u.id = j.requested_by WHERE ${w.sql}`, w.params),
    query<RowDataPacket>(
      `SELECT j.id, j.kind, j.status, j.args_json, j.created_at, j.started_at, j.finished_at, j.exit_code, j.log_tail, COALESCE(u.email, u.phone) requested_by_label
         FROM admin_jobs j LEFT JOIN users u ON u.id = j.requested_by
        WHERE ${w.sql} ORDER BY ${col} ${f.dir === "asc" ? "ASC" : "DESC"}, j.id DESC LIMIT ? OFFSET ?`,
      [...w.params, size, (f.page - 1) * size],
    ),
  ]);
  return { rows: rows.map(mapRow), total: Number(n) };
}
