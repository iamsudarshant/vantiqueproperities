import "server-only";
import type { RowDataPacket } from "@/lib/pg-compat";
import { writeAudit } from "../audit";
import { query } from "../db";
import { resolveProject } from "./buyers";
import { advanceIfEarlier } from "./leads";
import { VISIT_STATUSES } from "./options";
import { addLeadEvent, assertAssignable, canManageCrm, CrmError, leadScope, lockLead, withTx, type CrmActor } from "./scope";

/**
 * Site visits (spec §6.1 column 4): project, date/time, assigned agent, status, feedback, notes.
 * Scheduling a visit moves an earlier active lead forward to "Site visit scheduled". A reschedule closes the old
 * visit as "rescheduled" and creates a new one linked to it, so the history is kept.
 */

export async function scheduleVisit(
  actor: CrmActor,
  leadId: number,
  v: { visitAt: string; projectRef: string | null; notes: string | null; assignedTo?: number | null },
): Promise<{ id: number; advanced: boolean }> {
  const project = v.projectRef ? await resolveProject(v.projectRef) : null;
  if (v.projectRef && !project) throw new CrmError("invalid", "No project matches that slug, link or MahaRERA number.");
  return withTx(async (conn) => {
    const lead = await lockLead(conn, actor, leadId);
    let assignee = lead.assignedTo;
    if (actor.role === "agent") assignee = actor.id;
    else if (v.assignedTo != null) {
      await assertAssignable(conn, v.assignedTo);
      assignee = v.assignedTo;
    }
    const projectId = project?.id ?? lead.projectId;
    const [res] = await conn.query(
      "INSERT INTO site_visits (enquiry_id, project_id, assigned_to, visit_at, notes, created_by) VALUES (?, ?, ?, ?, ?, ?)",
      [leadId, projectId, assignee, v.visitAt, v.notes, actor.id],
    );
    const id = Number((res as { insertId: number }).insertId);
    if (lead.buyerId && projectId) {
      await conn.query("INSERT IGNORE INTO buyer_projects (buyer_id, project_id, relation, created_by) VALUES (?, ?, 'interested', ?)", [lead.buyerId, projectId, actor.id]);
    }
    await addLeadEvent(conn, leadId, actor.id, "visit", { visitId: id, at: v.visitAt, projectId, ...(v.notes ? { text: v.notes.slice(0, 2000) } : {}) });
    await writeAudit(conn, actor.id, "crm.visit.schedule", "enquiry", leadId, { after: { visitId: id, at: v.visitAt, projectId, assignedTo: assignee } });
    const advanced = await advanceIfEarlier(conn, actor.id, lead, "site_visit", "Site visit scheduled");
    return { id, advanced };
  });
}

/** Updates a visit's status and feedback. "rescheduled" needs `newVisitAt` and creates the follow-on visit. */
export async function updateVisit(
  actor: CrmActor,
  visitId: number,
  u: { status: string; feedback: string | null; newVisitAt: string | null },
): Promise<number> {
  if (!(VISIT_STATUSES as readonly string[]).includes(u.status)) throw new CrmError("invalid", "Choose a visit status.");
  if (u.status === "rescheduled" && !u.newVisitAt) throw new CrmError("invalid", "Give the new date and time for the rescheduled visit.");
  return withTx(async (conn) => {
    const [[sv]] = await conn.query<RowDataPacket[]>("SELECT * FROM site_visits WHERE id = ? FOR UPDATE", [visitId]);
    if (!sv) throw new CrmError("not_found", "Visit not found.");
    const leadId = Number(sv.enquiry_id);
    const lead = await lockLead(conn, actor, leadId);
    if (sv.status === "rescheduled") throw new CrmError("stale", "This visit was already rescheduled; update the new one.");
    await conn.query("UPDATE site_visits SET status = ?, feedback = COALESCE(?, feedback) WHERE id = ?", [u.status, u.feedback, visitId]);
    let newId: number | null = null;
    if (u.status === "rescheduled" && u.newVisitAt) {
      const [res] = await conn.query(
        "INSERT INTO site_visits (enquiry_id, project_id, assigned_to, visit_at, notes, rescheduled_from_id, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [leadId, sv.project_id, sv.assigned_to, u.newVisitAt, sv.notes, visitId, actor.id],
      );
      newId = Number((res as { insertId: number }).insertId);
    }
    if (u.status === "completed" && lead.buyerId && sv.project_id) {
      await conn.query(
        `INSERT INTO buyer_projects (buyer_id, project_id, relation, created_by) VALUES (?, ?, 'visited', ?)
         ON DUPLICATE KEY UPDATE relation = IF(relation = 'booked', relation, 'visited')`,
        [lead.buyerId, sv.project_id, actor.id],
      );
    }
    await addLeadEvent(conn, leadId, actor.id, "visit_update", {
      visitId, status: u.status, ...(newId ? { newVisitId: newId, at: u.newVisitAt } : {}), ...(u.feedback ? { text: u.feedback.slice(0, 2000) } : {}),
    });
    await writeAudit(conn, actor.id, "crm.visit.update", "enquiry", leadId, {
      before: { visitId, status: sv.status }, after: { visitId, status: u.status, ...(newId ? { newVisitId: newId } : {}) },
    });
    return leadId;
  });
}

export type VisitRow = {
  id: number; enquiry_id: number; visit_at: string; status: string; feedback: string | null; notes: string | null;
  project_name: string | null; project_slug: string | null; assignee: string | null; lead_name: string; stage: string;
};

const VISIT_SELECT = `SELECT v.id, v.enquiry_id, v.visit_at, v.status, v.feedback, v.notes, p.name project_name, p.slug project_slug,
         COALESCE(u.full_name, u.email, u.phone) assignee, e.name lead_name, e.stage
    FROM site_visits v JOIN enquiries e ON e.id = v.enquiry_id
    LEFT JOIN projects p ON p.id = v.project_id LEFT JOIN users u ON u.id = v.assigned_to`;

export async function leadVisits(leadId: number): Promise<VisitRow[]> {
  return query<VisitRow>(`${VISIT_SELECT} WHERE v.enquiry_id = ? ORDER BY v.visit_at DESC, v.id DESC`, [leadId]);
}

export const VISIT_VIEWS = { upcoming: "Upcoming", past_due: "Awaiting outcome", completed: "Completed", cancelled: "Cancelled / no-show" } as const;
export type VisitView = keyof typeof VISIT_VIEWS;

export async function listVisits(actor: CrmActor, view: VisitView, opts: { assignee?: number | null; limit: number; offset: number }) {
  const s = leadScope(actor);
  const viewSql: Record<VisitView, string> = {
    upcoming: "v.status = 'scheduled' AND v.visit_at >= UTC_TIMESTAMP()",
    past_due: "v.status = 'scheduled' AND v.visit_at < UTC_TIMESTAMP()",
    completed: "v.status = 'completed'",
    cancelled: "v.status IN ('cancelled','no_show')",
  };
  const extra = opts.assignee && canManageCrm(actor) ? { sql: " AND v.assigned_to = ?", params: [opts.assignee] } : { sql: "", params: [] };
  const where = `${s.sql} AND ${viewSql[view]}${extra.sql}`;
  const params = [...s.params, ...extra.params];
  const [{ n }] = await query<{ n: number }>(`SELECT COUNT(*) n FROM site_visits v JOIN enquiries e ON e.id = v.enquiry_id WHERE ${where}`, params);
  const rows = await query<VisitRow>(
    `${VISIT_SELECT} WHERE ${where} ORDER BY v.visit_at ${view === "upcoming" ? "ASC" : "DESC"}, v.id DESC LIMIT ? OFFSET ?`,
    [...params, opts.limit, opts.offset],
  );
  const [c] = await query<Record<VisitView, number>>(
    `SELECT ${Object.entries(viewSql).map(([k, v]) => `SUM(${v}) \`${k}\``).join(", ")}
       FROM site_visits v JOIN enquiries e ON e.id = v.enquiry_id WHERE ${s.sql}${extra.sql}`,
    [...s.params, ...extra.params],
  );
  return {
    rows: rows.map((r) => ({ ...r, id: Number(r.id), enquiry_id: Number(r.enquiry_id) })),
    total: Number(n),
    counts: Object.fromEntries(Object.keys(viewSql).map((k) => [k, Number(c?.[k as VisitView] ?? 0)])) as Record<VisitView, number>,
  };
}
