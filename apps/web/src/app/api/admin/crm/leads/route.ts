import { getCurrentUser, hasRole } from "@/lib/auth";
import { parseFilters, Where } from "@/lib/admin-filters";
import { LEAD_SEGMENTS, LEAD_SORTS, listLeads, type LeadSegment } from "@/lib/crm/leads";
import { LEAD_SOURCES, PRIORITIES } from "@/lib/crm/pipeline";
import { canManageCrm } from "@/lib/crm/scope";
import { limitOrNull } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const PER_PAGE = 50;

/**
 * GET /api/admin/crm/leads?segment=&q=&source=&priority=&agent=&from=&to=&sort=&dir=&page= — paged lead list as JSON
 * (agents and above, else 404). Scoped on the server: agents only ever receive leads assigned to them, whatever
 * filters they send. At most 50 rows per page.
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user || !hasRole(user, "agent")) return new Response("Not found", { status: 404 });
  const limited = await limitOrNull("crm-api", 120, 60_000);
  if (limited) return limited;
  const sp = Object.fromEntries(new URL(req.url).searchParams.entries());
  const segment: LeadSegment = sp.segment && sp.segment in LEAD_SEGMENTS ? (sp.segment as LeadSegment) : "all";
  const f = parseFilters(sp, {
    q: true, dates: true, selects: { source: LEAD_SOURCES, priority: PRIORITIES }, sorts: Object.keys(LEAD_SORTS),
  });
  const w = new Where();
  w.addIf(f.sel.source, "e.lead_source = ?", f.sel.source);
  w.addIf(f.sel.priority, "e.priority = ?", f.sel.priority);
  if (canManageCrm(user) && sp.agent === "unassigned") w.add("e.assigned_to IS NULL");
  else if (canManageCrm(user) && /^\d{1,15}$/.test(sp.agent ?? "")) w.add("e.assigned_to = ?", Number(sp.agent));
  w.search(["e.name", "e.phone", "e.email", "p.name", "CAST(e.id AS CHAR)"], f.q);
  w.dateRange("e.created_at", f.from, f.to);
  try {
    const { rows, total } = await listLeads(user, {
      segment, where: { sql: w.sql, params: w.params }, sort: (f.sort ?? "received") as keyof typeof LEAD_SORTS, dir: f.dir,
      limit: PER_PAGE, offset: (f.page - 1) * PER_PAGE,
    });
    return Response.json(
      {
        page: f.page, perPage: PER_PAGE, total,
        leads: rows.map((r) => ({
          id: r.id, name: r.name, phone: r.phone, email: r.email, stage: r.stage, spam: r.status === "spam", priority: r.priority, source: r.lead_source,
          type: r.enquiry_type, budget: r.budget_band, project: r.project_name ? { name: r.project_name, slug: r.project_slug } : null,
          assignee: r.assignee, createdAt: r.created_at, stageChangedAt: r.stage_changed_at, lastContactAt: r.last_contact_at, nextFollowUpAt: r.next_follow_up_at,
        })),
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    console.error("[crm] leads api", e);
    return Response.json({ error: "Leads are unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
