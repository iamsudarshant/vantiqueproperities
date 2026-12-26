import { listLeads } from "@/lib/crm/leads";
import { CONTACT_METHODS, CONTACT_OUTCOMES, FOLLOW_UP_TYPES } from "@/lib/crm/options";
import { BUDGET_BANDS, ENQUIRY_TYPES } from "@/lib/enquiry-schema";
import { json, preflight, withOfflineUser } from "@/lib/offline/auth";

export const dynamic = "force-dynamic";

const iso = (v: string | null) => (v ? `${String(v).replace(" ", "T").slice(0, 19)}Z` : null);

/** Leads this staff member may see (agents: their own; editors and admins: all), open ones, newest first, max 500. */
export function GET(req: Request) {
  return withOfflineUser(req, async (u) => {
    const { rows } = await listLeads(
      { id: u.id, role: u.role },
      { segment: "all", where: { sql: "e.deleted_at IS NULL AND e.stage NOT IN ('won','lost')", params: [] }, sort: "received", dir: "desc", limit: 500, offset: 0 },
    );
    return json(req, {
      leads: rows.map((r) => ({
        id: r.id, name: r.name, phone: r.phone, email: r.email, stage: r.stage, priority: r.priority, projectId: r.project_id, projectName: r.project_name,
        assignedTo: r.assigned_to, nextFollowUpAt: iso(r.next_follow_up_at), lastContactAt: iso(r.last_contact_at), createdAt: iso(r.created_at),
      })),
      options: { contactMethods: CONTACT_METHODS, contactOutcomes: CONTACT_OUTCOMES, followUpTypes: FOLLOW_UP_TYPES, budgetBands: BUDGET_BANDS, enquiryTypes: ENQUIRY_TYPES },
    });
  });
}
export const OPTIONS = preflight;
