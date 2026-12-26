import "server-only";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import type { Role } from "../auth";
import { writeAudit } from "../audit";
import { pool } from "../db";
import { isStage, statusForStage, type Stage } from "./pipeline";

/**
 * Role-aware data scoping for the CRM (spec §7: "role-aware data filtering on the backend"). Every CRM query and
 * write goes through these helpers; nothing trusts a filter or id posted by the browser.
 *
 *  - agent: only leads assigned to them; buyers assigned to them or with one of their leads.
 *  - editor, admin: everything (owner decision 4: editors keep full enquiry/CRM access).
 *  - archived (soft-deleted) leads and buyers are excluded everywhere.
 */
export type CrmActor = { id: number; role: Role };

const RANK: Record<Role, number> = { user: 0, agent: 1, editor: 2, admin: 3 };
export const isStaff = (a: CrmActor | null | undefined): a is CrmActor => !!a && RANK[a.role] >= RANK.agent;
/** Editors and admins: see every lead, create buyers/leads, assign. */
export const canManageCrm = (a: CrmActor) => RANK[a.role] >= RANK.editor;
export const isAdmin = (a: CrmActor) => a.role === "admin";

export type SqlFragment = { sql: string; params: unknown[] };

/** WHERE fragment for enquiries (leads) visible to `actor`. `alias` is a code constant, never user input. */
export function leadScope(actor: CrmActor, alias = "e"): SqlFragment {
  if (!isStaff(actor)) return { sql: "1=0", params: [] };
  if (actor.role === "agent") return { sql: `${alias}.deleted_at IS NULL AND ${alias}.assigned_to = ?`, params: [actor.id] };
  return { sql: `${alias}.deleted_at IS NULL`, params: [] };
}

/** WHERE fragment for buyers visible to `actor`. */
export function buyerScope(actor: CrmActor, alias = "b"): SqlFragment {
  if (!isStaff(actor)) return { sql: "1=0", params: [] };
  if (actor.role === "agent") {
    return {
      sql: `${alias}.deleted_at IS NULL AND (${alias}.assigned_to = ? OR EXISTS (SELECT 1 FROM enquiries sx WHERE sx.buyer_id = ${alias}.id AND sx.assigned_to = ? AND sx.deleted_at IS NULL))`,
      params: [actor.id, actor.id],
    };
  }
  return { sql: `${alias}.deleted_at IS NULL`, params: [] };
}

export type CrmErrorCode = "not_found" | "forbidden" | "stale" | "invalid" | "transition" | "conflict";
/** An expected, user-facing failure (the message is safe to show). Anything else is logged and shown generically. */
export class CrmError extends Error {
  constructor(public code: CrmErrorCode, message: string, public current?: string) {
    super(message);
    this.name = "CrmError";
  }
}

/** Maps any thrown error to a message for the UI (CrmError messages verbatim; everything else generic + logged). */
export function crmErrorMessage(e: unknown, fallback = "Could not save. Please try again."): string {
  if (e instanceof CrmError) return e.message;
  console.error("[crm]", e);
  return fallback;
}

/** Runs `fn` in a transaction on one pooled connection. */
export async function withTx<T>(fn: (conn: PoolConnection) => Promise<T>): Promise<T> {
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    const out = await fn(conn);
    await conn.commit();
    return out;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    conn.release();
  }
}

export type LockedLead = {
  id: number;
  name: string;
  stage: Stage;
  status: string;
  assignedTo: number | null;
  projectId: number | null;
  buyerId: number | null;
};

/**
 * Locks one lead row (SELECT … FOR UPDATE) after checking `actor` may see it. A lead outside the actor's scope is
 * reported exactly like a missing one ("Lead not found."), so ids cannot be probed.
 */
export async function lockLead(conn: PoolConnection, actor: CrmActor, id: number): Promise<LockedLead> {
  if (!isStaff(actor) || !Number.isSafeInteger(id) || id <= 0) throw new CrmError("not_found", "Lead not found.");
  const [[r]] = await conn.query<RowDataPacket[]>(
    "SELECT id, name, stage, status, assigned_to, project_id, buyer_id FROM enquiries WHERE id = ? AND deleted_at IS NULL FOR UPDATE",
    [id],
  );
  if (!r) throw new CrmError("not_found", "Lead not found.");
  const assignedTo = r.assigned_to == null ? null : Number(r.assigned_to);
  if (actor.role === "agent" && assignedTo !== actor.id) throw new CrmError("not_found", "Lead not found.");
  return {
    id: Number(r.id), name: String(r.name), stage: isStage(r.stage) ? r.stage : "new_lead", status: String(r.status), assignedTo,
    projectId: r.project_id == null ? null : Number(r.project_id), buyerId: r.buyer_id == null ? null : Number(r.buyer_id),
  };
}

/** Appends one row to the lead's activity timeline (enquiry_events). Returns the event id. */
export async function addLeadEvent(conn: PoolConnection, leadId: number, actorId: number | null, kind: string, payload: Record<string, unknown>): Promise<number> {
  const [res] = await conn.query("INSERT INTO enquiry_events (enquiry_id, actor_id, kind, payload_json) VALUES (?, ?, ?, ?)", [
    leadId, actorId, kind.slice(0, 40), JSON.stringify(payload),
  ]);
  return Number((res as { insertId: number }).insertId);
}

/**
 * Writes a stage change for an already-locked lead: enquiries.stage/status/stage_changed_at, lead_stage_history,
 * the timeline event and the audit row. Callers validate the transition first (checkTransition).
 */
export async function writeStageChange(
  conn: PoolConnection,
  actorId: number | null,
  lead: LockedLead,
  to: Stage,
  opts: { reason?: string | null; onHoldUntil?: string | null; spam?: boolean } = {},
): Promise<void> {
  const reason = opts.reason?.trim().slice(0, 300) || null;
  const status = opts.spam ? "spam" : statusForStage(to, to === "lost" ? lead.status : null);
  await conn.query(
    `UPDATE enquiries SET stage = ?, status = ?, stage_changed_at = UTC_TIMESTAMP(),
            lost_reason = ?, on_hold_until = ?
      WHERE id = ?`,
    [to, status, to === "lost" ? reason ?? (opts.spam ? "spam" : null) : null, to === "on_hold" ? opts.onHoldUntil ?? null : null, lead.id],
  );
  await conn.query("INSERT INTO lead_stage_history (enquiry_id, from_stage, to_stage, actor_id, reason) VALUES (?, ?, ?, ?, ?)", [
    lead.id, lead.stage, to, actorId, reason,
  ]);
  await addLeadEvent(conn, lead.id, actorId, "stage", { from: lead.stage, to, ...(reason ? { reason } : {}) });
  await writeAudit(conn, actorId, "crm.lead.stage", "enquiry", lead.id, {
    before: { stage: lead.stage, status: lead.status },
    after: { stage: to, status, ...(reason ? { reason } : {}) },
  });
  lead.stage = to;
  lead.status = status;
}

/** Validates that `userId` is an active agent/admin (the roles a lead or buyer may be assigned to). */
export async function assertAssignable(conn: PoolConnection, userId: number): Promise<void> {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new CrmError("invalid", "Invalid assignee.");
  const [[u]] = await conn.query<RowDataPacket[]>("SELECT id FROM users WHERE id = ? AND is_active = 1 AND role IN ('agent','admin')", [userId]);
  if (!u) throw new CrmError("invalid", "Assignee must be an active agent or admin.");
}
