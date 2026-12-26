import "server-only";
import type { PoolConnection } from "@/lib/pg-compat";
import { execute } from "./db";

/**
 * Shared audit writer (contract C4, docs/PRODUCTION_READY_PLAN.md). One row in `audit_log` per important action.
 * Action names: crm.* (CRM), security.block / security.unblock / security.allow (security workstream).
 *
 * Personal contact data never goes into the audit trail: any key that looks like a phone, email or WhatsApp number
 * (at any depth of `diff`) is replaced by "[redacted]". Pass `conn` to write inside the caller's transaction.
 */
export async function writeAudit(
  conn: PoolConnection | null,
  actorId: number | null,
  action: string,
  entityType: string,
  entityId: string | number,
  diff?: { before?: unknown; after?: unknown },
): Promise<void> {
  const sql = "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)";
  const params = [
    actorId,
    action.slice(0, 60),
    entityType.slice(0, 40),
    String(entityId).slice(0, 64),
    diff === undefined ? null : JSON.stringify(redactDiff(diff)),
  ];
  if (conn) await conn.query(sql, params);
  else await execute(sql, params);
}

/** Keys whose values are personal contact data (case-insensitive, matched anywhere in the key name). */
const SENSITIVE_KEY = /phone|e[-_]?mail|whatsapp|mobile/i;
export const REDACTED = "[redacted]";
const MAX_DEPTH = 8;

/** Deep copy with contact-data keys redacted. Pure; exported for tests. */
export function redactDiff<T>(value: T): T {
  return redact(value, 0) as T;
}

function redact(v: unknown, depth: number): unknown {
  if (v === null || typeof v !== "object") return v;
  if (depth >= MAX_DEPTH) return "[truncated]";
  if (Array.isArray(v)) return v.map((x) => redact(x, depth + 1));
  if (v instanceof Date) return v.toISOString();
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY.test(k) && x != null && x !== "" ? REDACTED : redact(x, depth + 1);
  }
  return out;
}
