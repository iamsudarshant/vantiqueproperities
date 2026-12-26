import Link from "next/link";
import { PageHeader, Pager, SegmentLinks, capitalize, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { PriorityBadge, StageBadge } from "@/components/crm/Badges";
import { Kanban, Plus, Tray } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { filterHref, filterParams, hasActiveFilters, parseFilters, Where } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { query } from "@/lib/db";
import { assignableStaff, LEAD_SEGMENTS, LEAD_SORTS, leadSegmentCounts, listLeads, type LeadSegment } from "@/lib/crm/leads";
import { formatDay, formatIst, isPastUtc } from "@/lib/crm/options";
import { LEAD_SOURCES, PRIORITIES, sourceLabel } from "@/lib/crm/pipeline";
import { canManageCrm, leadScope } from "@/lib/crm/scope";
import { ENQUIRY_TYPES } from "@/lib/enquiry-schema";

export const dynamic = "force-dynamic";

const PER_PAGE = 50;
const SORT_KEYS = Object.keys(LEAD_SORTS) as (keyof typeof LEAD_SORTS)[];
const SORT_LABEL: Record<keyof typeof LEAD_SORTS, string> = {
  received: "Received", stage_changed: "Stage changed", next_follow_up: "Next follow-up", last_contact: "Last contact", priority: "Priority", name: "Name",
};

/** Lead list (spec §5.2): segments, search, filters, sorting, pagination, date range. Scoped on the server. */
export default async function LeadsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  const manage = canManageCrm(me);
  const sp = await searchParams;
  const rawSeg = Array.isArray(sp.segment) ? sp.segment[0] : sp.segment;
  const segment: LeadSegment = rawSeg && rawSeg in LEAD_SEGMENTS ? (rawSeg as LeadSegment) : "all";
  const scope = leadScope(me);

  const [staff, projects] = await Promise.all([
    manage ? assignableStaff() : Promise.resolve([]),
    query<{ id: number; name: string }>(
      `SELECT DISTINCT p.id, p.name FROM enquiries e JOIN projects p ON p.id = e.project_id WHERE ${scope.sql} ORDER BY p.name LIMIT 300`,
      scope.params,
    ),
  ]);
  const f = parseFilters(sp, {
    q: true, dates: true,
    selects: {
      agent: [...staff.map((s) => String(s.id)), "unassigned"],
      source: LEAD_SOURCES,
      priority: PRIORITIES,
      type: ENQUIRY_TYPES,
      project: projects.map((p) => String(p.id)),
    },
    sorts: SORT_KEYS,
  });

  const w = new Where();
  if (manage && f.sel.agent === "unassigned") w.add("e.assigned_to IS NULL");
  else if (manage && f.sel.agent) w.add("e.assigned_to = ?", Number(f.sel.agent));
  w.addIf(f.sel.source, "e.lead_source = ?", f.sel.source);
  w.addIf(f.sel.priority, "e.priority = ?", f.sel.priority);
  w.addIf(f.sel.type, "e.enquiry_type = ?", f.sel.type);
  w.addIf(f.sel.project, "e.project_id = ?", Number(f.sel.project));
  w.search(["e.name", "e.phone", "e.email", "p.name", "e.message", "e.subject", "CAST(e.id AS CHAR)"], f.q);
  w.dateRange("e.created_at", f.from, f.to);

  const [counts, { rows, total }] = await Promise.all([
    leadSegmentCounts(me),
    listLeads(me, {
      segment, where: { sql: w.sql, params: w.params }, sort: (f.sort ?? "received") as keyof typeof LEAD_SORTS, dir: f.dir,
      limit: PER_PAGE, offset: (f.page - 1) * PER_PAGE,
    }),
  ]);
  const pages = Math.ceil(total / PER_PAGE);
  const keep: Record<string, string> = segment !== "all" ? { segment } : {};
  const segHref = (s: LeadSegment) => filterHref("/admin/leads", f, { page: null }, s === "all" ? {} : { segment: s });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Leads"
        description={
          manage
            ? "Every enquiry is a lead. Contact details are visible only here, to staff. New leads are not auto-assigned: assign them from the lead page."
            : "Leads assigned to you. Contact details are visible only to staff."
        }
        actions={
          <>
            <Link href="/admin/leads/board" className={btn({ variant: "secondary" })}><Kanban size={20} aria-hidden />Kanban board</Link>
            {manage && <Link href="/admin/leads/new" className={btn({ variant: "primary" })}><Plus size={20} aria-hidden />New lead</Link>}
          </>
        }
      />

      <SegmentLinks
        label="Lead segments"
        items={(Object.keys(LEAD_SEGMENTS) as LeadSegment[]).map((s) => ({ href: segHref(s), label: LEAD_SEGMENTS[s].label, active: s === segment, count: counts[s] }))}
      />

      <TableFilters
        label="Filter leads"
        values={filterParams(f)}
        keep={keep}
        resultLabel={`${total.toLocaleString("en-IN")} matching lead${total === 1 ? "" : "s"}`}
        fields={[
          { kind: "search", label: "Search", placeholder: "Name, phone, email, project or #id" },
          ...(manage
            ? [{ kind: "select" as const, name: "agent", label: "Sales agent", options: [{ value: "unassigned", label: "Unassigned" }, ...staff.map((s) => ({ value: String(s.id), label: s.label }))], allLabel: "Anyone" }]
            : []),
          { kind: "select", name: "project", label: "Project", options: projects.map((p) => ({ value: String(p.id), label: p.name })), allLabel: "All projects" },
          { kind: "select", name: "source", label: "Lead source", options: LEAD_SOURCES.map((s) => ({ value: s, label: sourceLabel(s) })), allLabel: "All sources" },
          { kind: "select", name: "priority", label: "Priority", options: PRIORITIES.map((p) => ({ value: p, label: capitalize(p) })), allLabel: "Any" },
          { kind: "select", name: "type", label: "Enquiry type", options: ENQUIRY_TYPES.map((t) => ({ value: t, label: capitalize(t) })), allLabel: "All types" },
          { kind: "dates", label: "Received" },
          { kind: "sort", options: SORT_KEYS.map((k) => ({ value: k, label: SORT_LABEL[k] })) },
        ]}
      />

      {rows.length === 0 ? (
        <EmptyState
          icon={Tray}
          title={segment !== "all" || hasActiveFilters(f) ? "No leads match these filters" : "No leads yet"}
          action={segment !== "all" || hasActiveFilters(f) ? <Link href="/admin/leads" className={btn({ variant: "secondary", size: "sm" })}>Show all leads</Link> : undefined}
        >
          {manage ? "Enquiries from project pages and the contact form appear here as they arrive." : "Leads appear here once they are assigned to you."}
        </EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Leads</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Lead</th>
                <th scope="col" className={thCls}>Project</th>
                <th scope="col" className={thCls}>Stage</th>
                <th scope="col" className={thCls}>Source</th>
                {manage && <th scope="col" className={thCls}>Agent</th>}
                <th scope="col" className={thCls}>Next follow-up</th>
                <th scope="col" className={thCls}>Last contact</th>
                <th scope="col" className={thCls}>Received</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => {
                const overdue = isPastUtc(r.next_follow_up_at);
                return (
                  <tr key={r.id} data-lead-row={r.id}>
                    <td className={tdCls}>
                      <Link href={`/admin/leads/${r.id}`} className="font-semibold text-accent underline">{r.name}</Link>
                      <span className="ml-1.5 text-xs text-ink-3">#{r.id}</span>
                      <div className="mt-0.5 text-xs text-ink-2">{r.phone ?? r.email ?? ""}</div>
                      {r.subject && <div className="mt-0.5 text-xs text-ink-2">Contact us: {r.subject}</div>}
                    </td>
                    <td className={`${tdCls} max-w-56`}>
                      {r.project_slug ? <Link href={`/projects/${r.project_slug}`} className="wrap-anywhere text-ink hover:underline">{r.project_name}</Link> : <span className="text-ink-3">General</span>}
                      {r.project_id != null && (
                        <Link href={`/admin/projects/${r.project_id}#audience`} className="mt-0.5 block text-xs text-ink-2 underline hover:text-ink">
                          Visitors &amp; leads<span className="sr-only"> for {r.project_name ?? "this project"}</span>
                        </Link>
                      )}
                    </td>
                    <td className={tdCls}>
                      <div className="flex flex-wrap gap-1"><StageBadge stage={r.stage} spam={r.status === "spam"} /><PriorityBadge priority={r.priority} /></div>
                    </td>
                    <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{sourceLabel(r.lead_source)}</td>
                    {manage && <td className={`${tdCls} text-ink-2`}>{r.assignee ?? <span className="text-indicative">Unassigned</span>}</td>}
                    <td className={`${tdCls} whitespace-nowrap ${overdue ? "font-semibold text-danger" : "text-ink-2"}`}>
                      {r.next_follow_up_at ? `${overdue ? "Overdue · " : ""}${formatIst(r.next_follow_up_at)}` : "—"}
                    </td>
                    <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatIst(r.last_contact_at)}</td>
                    <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatDay(r.created_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        prev={f.page > 1 ? filterHref("/admin/leads", f, { page: f.page - 1 }, keep) : null}
        next={f.page < pages ? filterHref("/admin/leads", f, { page: f.page + 1 }, keep) : null}
      />
    </div>
  );
}
