import "server-only";
import { query } from "../db";
import { istMonthStartUtc } from "../analytics/view-filter";
import { listLeads, type LeadRow } from "./leads";
import { isStage, STAGES, type Stage } from "./pipeline";
import { buyerScope, leadScope, type CrmActor } from "./scope";

/**
 * Interest and lead numbers for one project (admin "Visitors & leads" section). Lead figures follow the CRM rules
 * (lib/crm/scope.ts): agents count and see only leads assigned to them; editors and admins see every lead. Buyers
 * linked through buyer_projects are counted in buyerScope. Customer shortlists (saved_projects) carry no lead data,
 * so that count is project-wide for every staff role.
 */

export type ProjectAudience = {
  saved: { total: number; last30: number };
  buyers: { total: number; byRelation: Record<string, number> };
  leads: {
    total: number; thisMonth: number; last30: number; byStage: Record<Stage, number>; bySource: { source: string; n: number }[];
    won: number; lost: number; spam: number;
  };
  visits: { upcoming: number; scheduled: number; completed: number; noShow: number };
  recent: LeadRow[];
  recentTotal: number;
};

const n = (x: unknown) => Number(x ?? 0);

export async function projectAudience(actor: CrmActor, projectId: number, recentLimit = 25): Promise<ProjectAudience> {
  const s = leadScope(actor);
  const b = buyerScope(actor);
  const monthStart = istMonthStartUtc();
  const [[saved], buyerRows, stageRows, sourceRows, [lt], [v], recent] = await Promise.all([
    query<{ total: number; last30: number }>(
      `SELECT COUNT(*) total, COALESCE(SUM(sp.created_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY), 0) last30
         FROM saved_projects sp JOIN users u ON u.id = sp.user_id
        WHERE sp.project_id = ? AND u.role = 'user'`,
      [projectId],
    ),
    query<{ relation: string; n: number }>(
      `SELECT bp.relation, COUNT(*) n FROM buyer_projects bp JOIN buyers b ON b.id = bp.buyer_id
        WHERE bp.project_id = ? AND ${b.sql} GROUP BY bp.relation`,
      [projectId, ...b.params],
    ),
    query<{ stage: string; n: number }>(`SELECT e.stage, COUNT(*) n FROM enquiries e WHERE e.project_id = ? AND ${s.sql} GROUP BY e.stage`, [projectId, ...s.params]),
    query<{ source: string; n: number }>(
      `SELECT e.lead_source source, COUNT(*) n FROM enquiries e WHERE e.project_id = ? AND ${s.sql} GROUP BY e.lead_source ORDER BY n DESC, source`,
      [projectId, ...s.params],
    ),
    query<{ month: number; last30: number; spam: number }>(
      `SELECT COALESCE(SUM(e.created_at >= ?), 0) AS month, COALESCE(SUM(e.created_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY), 0) last30,
              COALESCE(SUM(e.status = 'spam'), 0) spam
         FROM enquiries e WHERE e.project_id = ? AND ${s.sql}`,
      [monthStart, projectId, ...s.params],
    ),
    // A visit belongs to this project when it names it, or names none and its lead is for this project.
    query<{ upcoming: number; scheduled: number; completed: number; no_show: number }>(
      `SELECT COALESCE(SUM(v.status = 'scheduled' AND v.visit_at >= UTC_TIMESTAMP()), 0) upcoming, COALESCE(SUM(v.status = 'scheduled'), 0) scheduled,
              COALESCE(SUM(v.status = 'completed'), 0) completed, COALESCE(SUM(v.status = 'no_show'), 0) no_show
         FROM site_visits v JOIN enquiries e ON e.id = v.enquiry_id
        WHERE (v.project_id = ? OR (v.project_id IS NULL AND e.project_id = ?)) AND ${s.sql}`,
      [projectId, projectId, ...s.params],
    ),
    listLeads(actor, { segment: "all", where: { sql: "e.project_id = ?", params: [projectId] }, sort: "received", dir: "desc", limit: recentLimit, offset: 0 }),
  ]);
  const byStage = Object.fromEntries(STAGES.map((st) => [st, 0])) as Record<Stage, number>;
  for (const r of stageRows) if (isStage(r.stage)) byStage[r.stage] = n(r.n);
  const byRelation: Record<string, number> = {};
  for (const r of buyerRows) byRelation[r.relation] = n(r.n);
  return {
    saved: { total: n(saved?.total), last30: n(saved?.last30) },
    buyers: { total: Object.values(byRelation).reduce((a, x) => a + x, 0), byRelation },
    leads: {
      total: Object.values(byStage).reduce((a, x) => a + x, 0), thisMonth: n(lt?.month), last30: n(lt?.last30), byStage,
      bySource: sourceRows.map((r) => ({ source: r.source, n: n(r.n) })), won: byStage.won, lost: byStage.lost, spam: n(lt?.spam),
    },
    visits: { upcoming: n(v?.upcoming), scheduled: n(v?.scheduled), completed: n(v?.completed), noShow: n(v?.no_show) },
    recent: recent.rows,
    recentTotal: recent.total,
  };
}
