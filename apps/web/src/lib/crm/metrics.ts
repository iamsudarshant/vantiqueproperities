import "server-only";
import { query } from "../db";
import { istDayBoundsUtc } from "./options";
import { buyerScope, canManageCrm, leadScope, type CrmActor } from "./scope";

/**
 * Dashboard and report numbers (spec §4.1, §7). Every figure is computed in the actor's scope (agents: their own
 * leads only), straight from the database.
 */

export type CrmMetrics = {
  buyers: number; leads: number; newLeads: number; activeLeads: number; followUpsDue: number; followUpsToday: number;
  followUpsOverdue: number; visitsScheduled: number; negotiations: number; closing: number; won: number; lost: number; onHold: number;
};

export async function crmMetrics(actor: CrmActor): Promise<CrmMetrics> {
  const s = leadScope(actor);
  const b = buyerScope(actor);
  const { end } = istDayBoundsUtc();
  const [[l], [fu], [v], [bu]] = await Promise.all([
    query<Record<string, number>>(
      `SELECT COUNT(*) leads, SUM(e.stage = 'new_lead') new_leads,
              SUM(e.stage IN ('contacted','follow_up','site_visit','negotiation','closing')) active_leads,
              SUM(e.stage = 'negotiation') negotiations, SUM(e.stage = 'closing') closing,
              SUM(e.stage = 'won') won, SUM(e.stage = 'lost') lost, SUM(e.stage = 'on_hold') on_hold
         FROM enquiries e WHERE ${s.sql}`,
      s.params,
    ),
    query<Record<string, number>>(
      `SELECT SUM(f.due_at < ?) due, SUM(f.due_at >= UTC_TIMESTAMP() AND f.due_at < ?) today, SUM(f.due_at < UTC_TIMESTAMP()) overdue
         FROM lead_follow_ups f JOIN enquiries e ON e.id = f.enquiry_id
        WHERE f.status = 'pending' AND ${s.sql}${actor.role === "agent" ? " AND (f.assigned_to = ? OR f.assigned_to IS NULL)" : ""}`,
      [end, end, ...s.params, ...(actor.role === "agent" ? [actor.id] : [])],
    ),
    query<{ n: number }>(
      `SELECT COUNT(*) n FROM site_visits v JOIN enquiries e ON e.id = v.enquiry_id
        WHERE v.status = 'scheduled' AND v.visit_at >= UTC_TIMESTAMP() AND ${s.sql}`,
      s.params,
    ),
    query<{ n: number }>(`SELECT COUNT(*) n FROM buyers b WHERE ${b.sql}`, b.params),
  ]);
  const n = (x: unknown) => Number(x ?? 0);
  return {
    buyers: n(bu?.n), leads: n(l?.leads), newLeads: n(l?.new_leads), activeLeads: n(l?.active_leads), followUpsDue: n(fu?.due),
    followUpsToday: n(fu?.today), followUpsOverdue: n(fu?.overdue), visitsScheduled: n(v?.n), negotiations: n(l?.negotiations),
    closing: n(l?.closing), won: n(l?.won), lost: n(l?.lost), onHold: n(l?.on_hold),
  };
}

export type ProjectCounts = { total: number; published: number; draft: number };

export async function projectCounts(): Promise<ProjectCounts> {
  const [r] = await query<{ total: number; published: number }>("SELECT COUNT(*) total, COALESCE(SUM(is_published = 1), 0) published FROM projects");
  const total = Number(r?.total ?? 0);
  const published = Number(r?.published ?? 0);
  return { total, published, draft: total - published };
}

/** Agent dashboard lists: today's and overdue follow-ups, the next site visits, recently assigned leads. */
export async function agentWorklist(actor: CrmActor) {
  const s = leadScope(actor);
  const { end } = istDayBoundsUtc();
  const [followUps, visits, recent] = await Promise.all([
    query<{ id: number; enquiry_id: number; due_at: string; fu_type: string; notes: string | null; lead_name: string; overdue: number }>(
      `SELECT f.id, f.enquiry_id, f.due_at, f.fu_type, f.notes, e.name lead_name, f.due_at < UTC_TIMESTAMP() overdue
         FROM lead_follow_ups f JOIN enquiries e ON e.id = f.enquiry_id
        WHERE f.status = 'pending' AND f.due_at < ? AND ${s.sql} ORDER BY f.due_at ASC LIMIT 20`,
      [end, ...s.params],
    ),
    query<{ id: number; enquiry_id: number; visit_at: string; lead_name: string; project_name: string | null }>(
      `SELECT v.id, v.enquiry_id, v.visit_at, e.name lead_name, p.name project_name
         FROM site_visits v JOIN enquiries e ON e.id = v.enquiry_id LEFT JOIN projects p ON p.id = v.project_id
        WHERE v.status = 'scheduled' AND v.visit_at >= UTC_TIMESTAMP() AND ${s.sql} ORDER BY v.visit_at ASC LIMIT 10`,
      s.params,
    ),
    query<{ id: number; name: string; stage: string; priority: string; created_at: string; project_name: string | null }>(
      `SELECT e.id, e.name, e.stage, e.priority, e.created_at, p.name project_name
         FROM enquiries e LEFT JOIN projects p ON p.id = e.project_id
        WHERE ${s.sql} AND e.stage NOT IN ('won','lost') ORDER BY e.id DESC LIMIT 10`,
      s.params,
    ),
  ]);
  return { followUps, visits, recent };
}

/* ---------- Reports (editors and admins) ---------- */

export async function crmReports(actor: CrmActor, days: number) {
  if (!canManageCrm(actor)) throw new Error("Not authorised");
  const since = Math.max(7, Math.min(730, Math.floor(days)));
  const [byStage, bySource, byAgent, monthly, lostReasons, avgDays] = await Promise.all([
    query<{ stage: string; n: number }>("SELECT stage, COUNT(*) n FROM enquiries WHERE deleted_at IS NULL GROUP BY stage"),
    query<{ source: string; n: number; won: number; lost: number }>(
      `SELECT lead_source source, COUNT(*) n, SUM(stage = 'won') won, SUM(stage = 'lost') lost
         FROM enquiries WHERE deleted_at IS NULL AND created_at >= UTC_TIMESTAMP() - INTERVAL ? DAY GROUP BY lead_source ORDER BY n DESC`,
      [since],
    ),
    query<{ id: number | null; label: string | null; role: string | null; open: number; won: number; lost: number; total: number; overdue: number }>(
      `SELECT u.id, COALESCE(u.full_name, u.email, u.phone) label, u.role,
              SUM(e.stage NOT IN ('won','lost')) open, SUM(e.stage = 'won') won, SUM(e.stage = 'lost') lost, COUNT(*) total,
              (SELECT COUNT(*) FROM lead_follow_ups f WHERE f.assigned_to = u.id AND f.status = 'pending' AND f.due_at < UTC_TIMESTAMP()) overdue
         FROM enquiries e LEFT JOIN users u ON u.id = e.assigned_to
        WHERE e.deleted_at IS NULL AND e.created_at >= UTC_TIMESTAMP() - INTERVAL ? DAY
        GROUP BY u.id, label, u.role ORDER BY total DESC`,
      [since],
    ),
    query<{ month: string; created: number; won: number }>(
      `SELECT m.month, COALESCE(c.n, 0) created, COALESCE(w.n, 0) won FROM
         (SELECT DATE_FORMAT(created_at, '%Y-%m') AS month FROM enquiries WHERE deleted_at IS NULL AND created_at >= UTC_TIMESTAMP() - INTERVAL 12 MONTH
          UNION SELECT DATE_FORMAT(created_at, '%Y-%m') FROM lead_stage_history WHERE to_stage = 'won' AND created_at >= UTC_TIMESTAMP() - INTERVAL 12 MONTH) m
         LEFT JOIN (SELECT DATE_FORMAT(created_at, '%Y-%m') AS month, COUNT(*) n FROM enquiries WHERE deleted_at IS NULL GROUP BY month) c ON c.month = m.month
         LEFT JOIN (SELECT DATE_FORMAT(created_at, '%Y-%m') AS month, COUNT(DISTINCT enquiry_id) n FROM lead_stage_history WHERE to_stage = 'won' GROUP BY month) w ON w.month = m.month
        ORDER BY m.month`,
    ),
    query<{ reason: string; n: number }>(
      `SELECT COALESCE(NULLIF(lost_reason, ''), 'Not recorded') reason, COUNT(*) n FROM enquiries
        WHERE deleted_at IS NULL AND stage = 'lost' AND stage_changed_at >= UTC_TIMESTAMP() - INTERVAL ? DAY GROUP BY reason ORDER BY n DESC LIMIT 10`,
      [since],
    ),
    query<{ stage: string; days: number | null }>(
      `SELECT stage, AVG(TIMESTAMPDIFF(HOUR, COALESCE(stage_changed_at, created_at), UTC_TIMESTAMP())) / 24 days
         FROM enquiries WHERE deleted_at IS NULL AND stage IN ('new_lead','contacted','follow_up','site_visit','negotiation','closing') GROUP BY stage`,
    ),
  ]);
  const num = (x: unknown) => Number(x ?? 0);
  return {
    days: since,
    byStage: byStage.map((r) => ({ stage: r.stage, n: num(r.n) })),
    bySource: bySource.map((r) => ({ source: r.source, n: num(r.n), won: num(r.won), lost: num(r.lost) })),
    byAgent: byAgent.map((r) => ({ ...r, id: r.id == null ? null : Number(r.id), open: num(r.open), won: num(r.won), lost: num(r.lost), total: num(r.total), overdue: num(r.overdue) })),
    monthly: monthly.map((r) => ({ month: r.month, created: num(r.created), won: num(r.won) })),
    lostReasons: lostReasons.map((r) => ({ reason: r.reason, n: num(r.n) })),
    avgDaysInStage: avgDays.map((r) => ({ stage: r.stage, days: r.days == null ? null : Math.round(Number(r.days) * 10) / 10 })),
  };
}

/** Sales agents (and admins who take leads) with their current workload. Editors and admins. */
export async function agentWorkload(actor: CrmActor) {
  if (!canManageCrm(actor)) throw new Error("Not authorised");
  const rows = await query<{
    id: number; label: string; role: string; is_active: number; last_login_at: string | null; open: number; new_leads: number; won_30: number;
    overdue: number; upcoming_visits: number; buyers: number;
  }>(
    `SELECT u.id, COALESCE(u.full_name, u.email, u.phone) label, u.role, u.is_active, u.last_login_at,
            (SELECT COUNT(*) FROM enquiries e WHERE e.assigned_to = u.id AND e.deleted_at IS NULL AND e.stage NOT IN ('won','lost')) open,
            (SELECT COUNT(*) FROM enquiries e WHERE e.assigned_to = u.id AND e.deleted_at IS NULL AND e.stage = 'new_lead') new_leads,
            (SELECT COUNT(DISTINCT h.enquiry_id) FROM lead_stage_history h JOIN enquiries e ON e.id = h.enquiry_id
              WHERE e.assigned_to = u.id AND h.to_stage = 'won' AND h.created_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY) won_30,
            (SELECT COUNT(*) FROM lead_follow_ups f WHERE f.assigned_to = u.id AND f.status = 'pending' AND f.due_at < UTC_TIMESTAMP()) overdue,
            (SELECT COUNT(*) FROM site_visits v WHERE v.assigned_to = u.id AND v.status = 'scheduled' AND v.visit_at >= UTC_TIMESTAMP()) upcoming_visits,
            (SELECT COUNT(*) FROM buyers b WHERE b.assigned_to = u.id AND b.deleted_at IS NULL) buyers
       FROM users u WHERE u.role IN ('agent','admin')
      ORDER BY u.is_active DESC, u.role = 'admin', label`,
  );
  return rows.map((r) => ({
    ...r, id: Number(r.id), is_active: Number(r.is_active), open: Number(r.open), new_leads: Number(r.new_leads), won_30: Number(r.won_30),
    overdue: Number(r.overdue), upcoming_visits: Number(r.upcoming_visits), buyers: Number(r.buyers),
  }));
}
