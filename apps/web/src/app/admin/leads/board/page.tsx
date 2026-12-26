import Link from "next/link";
import { PageHeader } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { KanbanBoard, type KanbanCard } from "@/components/crm/KanbanBoard";
import { ListBullets, Plus } from "@/components/icons";
import { btn } from "@/components/ui";
import { parseFilters, filterParams, Where } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { assignableStaff, boardLeads } from "@/lib/crm/leads";
import { formatIst, isPastUtc } from "@/lib/crm/options";
import { ACTIVE_STAGES, daysSince, OUTCOME_STAGES, PRIORITIES, sourceLabel, type Stage } from "@/lib/crm/pipeline";
import { canManageCrm } from "@/lib/crm/scope";
import { moveLeadAction } from "../actions";

export const dynamic = "force-dynamic";

/**
 * Kanban board (spec §6): the six active stages, then Won, Lost and On hold. Agents see only their own leads.
 * Drag a card, or use its "Move to…" select (keyboard and touch). Moves are validated on the server.
 */
export default async function BoardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  const manage = canManageCrm(me);
  const sp = await searchParams;
  const staff = manage ? await assignableStaff() : [];
  const f = parseFilters(sp, { q: true, selects: { agent: [...staff.map((s) => String(s.id)), "unassigned"], priority: PRIORITIES } });
  const w = new Where();
  if (manage && f.sel.agent === "unassigned") w.add("e.assigned_to IS NULL");
  else if (manage && f.sel.agent) w.add("e.assigned_to = ?", Number(f.sel.agent));
  w.addIf(f.sel.priority, "e.priority = ?", f.sel.priority);
  w.search(["e.name", "e.phone", "e.email", "p.name", "CAST(e.id AS CHAR)"], f.q);

  const { cards, counts } = await boardLeads(me, { sql: w.sql, params: w.params });
  const columns: Stage[] = [...ACTIVE_STAGES, ...OUTCOME_STAGES];
  const list: KanbanCard[] = columns.flatMap((s) =>
    cards[s].map((c) => {
      return {
        id: c.id, name: c.name, phone: c.phone, stage: c.stage, priority: c.priority, project: c.project_name, budget: c.budget_band,
        source: sourceLabel(c.lead_source), assignee: c.assignee, lastInteraction: c.last_contact_at ? formatIst(c.last_contact_at) : null,
        nextFollowUp: c.next_follow_up_at ? formatIst(c.next_follow_up_at) : null, followUpOverdue: isPastUtc(c.next_follow_up_at),
        daysInStage: daysSince(c.stage_changed_at ?? c.created_at),
      };
    }),
  );

  return (
    <div className="space-y-5">
      <PageHeader
        title="Kanban board"
        description={
          manage
            ? "Drag a lead to another stage, or use its Move to… menu. Leads can skip forward, step back one stage, or go to Lost / On hold from anywhere; only admins reopen won or lost leads."
            : "Your leads by stage. Drag a card or use its Move to… menu."
        }
        actions={
          <>
            <Link href="/admin/leads" className={btn({ variant: "secondary" })}><ListBullets size={20} aria-hidden />List view</Link>
            {manage && <Link href="/admin/leads/new" className={btn({ variant: "primary" })}><Plus size={20} aria-hidden />New lead</Link>}
          </>
        }
      />
      <TableFilters
        label="Filter the board"
        values={filterParams(f)}
        fields={[
          { kind: "search", label: "Search", placeholder: "Name, phone, project or #id" },
          ...(manage
            ? [{ kind: "select" as const, name: "agent", label: "Sales agent", options: [{ value: "unassigned", label: "Unassigned" }, ...staff.map((s) => ({ value: String(s.id), label: s.label }))], allLabel: "Anyone" }]
            : []),
          { kind: "select", name: "priority", label: "Priority", options: PRIORITIES.map((p) => ({ value: p, label: p.charAt(0).toUpperCase() + p.slice(1) })), allLabel: "Any" },
        ]}
      />
      <KanbanBoard columns={columns} cards={list} counts={counts} role={me.role} moveAction={moveLeadAction} />
    </div>
  );
}
