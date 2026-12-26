import "server-only";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";

type Exec = Pick<PoolConnection, "query">;

/** Append an audit_log entry (actor may be null for CLI runs). */
export async function audit(
  conn: Exec | null,
  actorId: number | null,
  action: string,
  entityType: string | null,
  entityId: string | number | null,
  diff?: unknown,
): Promise<void> {
  await (conn ?? pool()).query(
    "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)",
    [actorId, action, entityType, entityId == null ? null : String(entityId), diff === undefined ? null : JSON.stringify(diff)],
  );
}

export type ConflictInput = {
  entity: string;
  entityId: string;
  field: string;
  valueA: string | null;
  sourceA: string;
  valueB: string | null;
  sourceB: string;
};

const cap = (s: string | null, n: number) => (s == null ? null : s.slice(0, n));

/**
 * Insert a conflict (MahaRERA = side A) unless the same disagreement is already logged (open or resolved).
 * Returns true when a new row was written.
 */
export async function logConflict(conn: Exec | null, c: ConflictInput): Promise<boolean> {
  const db = conn ?? pool();
  const params = [c.entity, c.entityId, c.field.slice(0, 64), cap(c.valueA, 1000), c.sourceA.slice(0, 200), cap(c.valueB, 1000), c.sourceB.slice(0, 200)];
  const [rows] = await db.query<RowDataPacket[]>(
    `SELECT id FROM conflict_log WHERE entity = ? AND entity_id = ? AND field = ? AND value_a <=> ? AND source_a = ? AND value_b <=> ? AND source_b = ? LIMIT 1`,
    params,
  );
  if (rows.length) return false;
  await db.query(
    "INSERT INTO conflict_log (entity, entity_id, field, value_a, source_a, value_b, source_b, resolution) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
    params,
  );
  return true;
}

/**
 * Record the outcome of an Agent task in pipeline_jobs (idempotent on (phase, entity_id, source)).
 * `source` must exist in source_registry.
 */
export async function recordJob(
  conn: Exec | null,
  j: { phase: number; agent: string; entityType: "rera" | "promoter" | "group"; entityId: string; source: string; status: string; errorCode?: string | null; result?: unknown },
): Promise<void> {
  await (conn ?? pool()).query<ResultSetHeader>(
    `INSERT INTO pipeline_jobs (phase, agent, entity_type, entity_id, source, status, attempts, error_code, result_json, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE status = VALUES(status), attempts = attempts + 1, error_code = VALUES(error_code),
       result_json = VALUES(result_json), started_at = VALUES(started_at), finished_at = VALUES(finished_at)`,
    [j.phase, j.agent, j.entityType, j.entityId, j.source, j.status, j.errorCode ?? null, j.result === undefined ? null : JSON.stringify(j.result)],
  );
}

/** Run fn inside a transaction on one pooled connection. */
export async function inTransaction<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const r = await fn(conn);
    await conn.commit();
    return r;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}
