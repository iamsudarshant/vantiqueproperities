import "server-only";
import type { PoolConnection, RowDataPacket } from "@/lib/pg-compat";
import { writeAudit } from "../audit";
import { query } from "../db";
import { FOLLOW_UP_STATUSES, FOLLOW_UP_TYPES, istDayBoundsUtc } from "./options";
import { addLeadEvent, assertAssignable, canManageCrm, CrmError, leadScope, lockLead, withTx, type CrmActor } from "./scope";

/**
 * Follow-ups (spec §6.1 column 3). A lead can have many; notes are never overwritten (completing one records
 * outcome_notes alongside the original notes). enquiries.next_follow_up_at caches the earliest pending due time.
 */

async function refreshNextFollowUp(conn: PoolConnection, leadId: number) {
  await conn.query(
    "UPDATE enquiries SET next_follow_up_at = (SELECT MIN(due_at) FROM lead_follow_ups WHERE enquiry_id = ? AND status = 'pending') WHERE id = ?",
    [leadId, leadId],
  );
}

export async function addFollowUp(
  actor: CrmActor,
  leadId: number,
  f: { dueAt: string; type: string; notes: string | null; assignedTo?: number | null },
): Promise<number> {
  if (!(FOLLOW_UP_TYPES as readonly string[]).includes(f.type)) throw new CrmError("invalid", "Choose a follow-up type.");
  return withTx(async (conn) => {
    const lead = await lockLead(conn, actor, leadId);
    // Agents schedule for themselves; editors/admins may pick someone (default: the lead's assignee).
    let assignee = lead.assignedTo;
    if (actor.role === "agent") assignee = actor.id;
    else if (f.assignedTo !== undefined && f.assignedTo !== null) {
      await assertAssignable(conn, f.assignedTo);
      assignee = f.assignedTo;
    }
    const [res] = await conn.query(
      "INSERT INTO lead_follow_ups (enquiry_id, assigned_to, due_at, fu_type, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)",
      [leadId, assignee, f.dueAt, f.type, f.notes, actor.id],
    );
    const id = Number((res as { insertId: number }).insertId);
    await refreshNextFollowUp(conn, leadId);
    await addLeadEvent(conn, leadId, actor.id, "follow_up", { followUpId: id, due: f.dueAt, type: f.type, ...(f.notes ? { text: f.notes.slice(0, 2000) } : {}) });
    await writeAudit(conn, actor.id, "crm.follow_up.create", "enquiry", leadId, { after: { followUpId: id, due: f.dueAt, type: f.type, assignedTo: assignee } });
    return id;
  });
}

/** Completes (done / missed / cancelled) a pending follow-up the actor can see. */
export async function completeFollowUp(actor: CrmActor, followUpId: number, c: { status: string; outcomeNotes: string | null }): Promise<number> {
  if (!(FOLLOW_UP_STATUSES as readonly string[]).includes(c.status) || c.status === "pending") throw new CrmError("invalid", "Choose done, missed or cancelled.");
  return withTx(async (conn) => {
    const [[fu]] = await conn.query<RowDataPacket[]>("SELECT id, enquiry_id, status FROM lead_follow_ups WHERE id = ? FOR UPDATE", [followUpId]);
    if (!fu) throw new CrmError("not_found", "Follow-up not found.");
    const leadId = Number(fu.enquiry_id);
    await lockLead(conn, actor, leadId); // scope check (agents: own leads only)
    if (fu.status !== "pending") throw new CrmError("stale", "This follow-up was already closed.");
    await conn.query(
      "UPDATE lead_follow_ups SET status = ?, completed_at = UTC_TIMESTAMP(), completed_by = ?, outcome_notes = ? WHERE id = ?",
      [c.status, actor.id, c.outcomeNotes, followUpId],
    );
    if (c.status === "done") await conn.query("UPDATE enquiries SET last_contact_at = UTC_TIMESTAMP() WHERE id = ?", [leadId]);
    await refreshNextFollowUp(conn, leadId);
    await addLeadEvent(conn, leadId, actor.id, "follow_up_done", { followUpId, status: c.status, ...(c.outcomeNotes ? { text: c.outcomeNotes.slice(0, 2000) } : {}) });
    await writeAudit(conn, actor.id, "crm.follow_up.complete", "enquiry", leadId, { before: { followUpId, status: "pending" }, after: { followUpId, status: c.status } });
    return leadId;
  });
}

export type FollowUpRow = {
  id: number; enquiry_id: number; due_at: string; fu_type: string; notes: string | null; status: string; completed_at: string | null;
  outcome_notes: string | null; assignee: string | null; lead_name: string; stage: string; project_name: string | null;
};

const FU_SELECT = `SELECT f.id, f.enquiry_id, f.due_at, f.fu_type, f.notes, f.status, f.completed_at, f.outcome_notes,
         COALESCE(u.full_name, u.email, u.phone) assignee, e.name lead_name, e.stage, p.name project_name
    FROM lead_follow_ups f JOIN enquiries e ON e.id = f.enquiry_id
    LEFT JOIN users u ON u.id = f.assigned_to LEFT JOIN projects p ON p.id = e.project_id`;

/** Follow-ups of one lead (after getLead succeeded for the actor). */
export async function leadFollowUps(leadId: number): Promise<FollowUpRow[]> {
  return query<FollowUpRow>(`${FU_SELECT} WHERE f.enquiry_id = ? ORDER BY f.status = 'pending' DESC, f.due_at DESC`, [leadId]);
}

export const FOLLOW_UP_VIEWS = { overdue: "Overdue", today: "Due today", upcoming: "Upcoming", done: "Closed" } as const;
export type FollowUpView = keyof typeof FOLLOW_UP_VIEWS;

/**
 * Follow-ups across leads in the actor's scope. Agents see follow-ups on their own leads (whoever they are assigned to);
 * editors/admins can narrow to one assignee with `assignee`.
 */
export async function listFollowUps(actor: CrmActor, view: FollowUpView, opts: { assignee?: number | null; limit: number; offset: number }) {
  const s = leadScope(actor);
  const { end } = istDayBoundsUtc();
  const viewSql: Record<FollowUpView, string> = {
    overdue: "f.status = 'pending' AND f.due_at < UTC_TIMESTAMP()",
    today: "f.status = 'pending' AND f.due_at >= UTC_TIMESTAMP() AND f.due_at < ?",
    upcoming: "f.status = 'pending' AND f.due_at >= ?",
    done: "f.status <> 'pending'",
  };
  const viewParams: Record<FollowUpView, unknown[]> = { overdue: [], today: [end], upcoming: [end], done: [] };
  const parts = [s.sql, viewSql[view]];
  const params: unknown[] = [...s.params, ...viewParams[view]];
  if (opts.assignee && canManageCrm(actor)) {
    parts.push("f.assigned_to = ?");
    params.push(opts.assignee);
  }
  const where = parts.join(" AND ");
  const [{ n }] = await query<{ n: number }>(`SELECT COUNT(*) n FROM lead_follow_ups f JOIN enquiries e ON e.id = f.enquiry_id WHERE ${where}`, params);
  const order = view === "done" ? "f.completed_at DESC" : view === "overdue" ? "f.due_at ASC" : "f.due_at ASC";
  const rows = await query<FollowUpRow>(`${FU_SELECT} WHERE ${where} ORDER BY ${order}, f.id DESC LIMIT ? OFFSET ?`, [...params, opts.limit, opts.offset]);
  // Count per view for the segment links.
  const [c] = await query<{ overdue: number; today: number; upcoming: number; done: number }>(
    `SELECT SUM(f.status = 'pending' AND f.due_at < UTC_TIMESTAMP()) overdue,
            SUM(f.status = 'pending' AND f.due_at >= UTC_TIMESTAMP() AND f.due_at < ?) today,
            SUM(f.status = 'pending' AND f.due_at >= ?) upcoming,
            SUM(f.status <> 'pending') done
       FROM lead_follow_ups f JOIN enquiries e ON e.id = f.enquiry_id
      WHERE ${s.sql}${opts.assignee && canManageCrm(actor) ? " AND f.assigned_to = ?" : ""}`,
    [end, end, ...s.params, ...(opts.assignee && canManageCrm(actor) ? [opts.assignee] : [])],
  );
  return {
    rows: rows.map((r) => ({ ...r, id: Number(r.id), enquiry_id: Number(r.enquiry_id) })),
    total: Number(n),
    counts: { overdue: Number(c?.overdue ?? 0), today: Number(c?.today ?? 0), upcoming: Number(c?.upcoming ?? 0), done: Number(c?.done ?? 0) },
  };
}
