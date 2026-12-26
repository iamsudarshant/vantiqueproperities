import Link from "next/link";
import { PageHeader, Pager, SegmentLinks, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { CrmStatusBadge, StageBadge } from "@/components/crm/Badges";
import { PersonSimpleWalk } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { filterParams, parseFilters } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { assignableStaff } from "@/lib/crm/leads";
import { formatIst } from "@/lib/crm/options";
import { canManageCrm } from "@/lib/crm/scope";
import { listVisits, VISIT_VIEWS, type VisitView } from "@/lib/crm/visits";

export const dynamic = "force-dynamic";
const PER_PAGE = 50;

/** Site visits (spec §6.1 column 4). Update a visit's outcome from the lead page. */
export default async function SiteVisitsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  const manage = canManageCrm(me);
  const sp = await searchParams;
  const rawView = Array.isArray(sp.view) ? sp.view[0] : sp.view;
  const view: VisitView = rawView && rawView in VISIT_VIEWS ? (rawView as VisitView) : "upcoming";
  const staff = manage ? await assignableStaff() : [];
  const f = parseFilters(sp, { selects: { agent: staff.map((s) => String(s.id)) } });
  const { rows, total, counts } = await listVisits(me, view, { assignee: f.sel.agent ? Number(f.sel.agent) : null, limit: PER_PAGE, offset: (f.page - 1) * PER_PAGE });
  const pages = Math.ceil(total / PER_PAGE);
  const href = (v: VisitView, page?: number) => {
    const p = new URLSearchParams({ view: v, ...(f.sel.agent ? { agent: f.sel.agent } : {}) });
    if (page && page > 1) p.set("page", String(page));
    return `/admin/site-visits?${p}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Site visits" description="Times are India Standard Time. Record the outcome (completed, rescheduled, cancelled, no-show) and feedback on the lead page." />
      <SegmentLinks label="Visit views" items={(Object.keys(VISIT_VIEWS) as VisitView[]).map((v) => ({ href: href(v), label: VISIT_VIEWS[v], active: v === view, count: counts[v] }))} />
      {manage && (
        <TableFilters label="Filter visits" values={filterParams(f)} keep={{ view }}
          fields={[{ kind: "select", name: "agent", label: "Sales agent", options: staff.map((s) => ({ value: String(s.id), label: s.label })), allLabel: "Anyone" }]} />
      )}
      {rows.length === 0 ? (
        <EmptyState icon={PersonSimpleWalk} title="No site visits here">Schedule a visit from a lead&apos;s page.</EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Site visits</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>When (IST)</th><th scope="col" className={thCls}>Lead</th><th scope="col" className={thCls}>Project</th>
                <th scope="col" className={thCls}>Status</th><th scope="col" className={thCls}>Agent</th><th scope="col" className={thCls}>Feedback / notes</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((v) => (
                <tr key={v.id} data-visit={v.id}>
                  <td className={`${tdCls} whitespace-nowrap`}>{formatIst(v.visit_at)}</td>
                  <td className={tdCls}>
                    <Link href={`/admin/leads/${v.enquiry_id}#visits`} className="font-medium text-accent underline">{v.lead_name}</Link>
                    <div className="mt-1"><StageBadge stage={v.stage} /></div>
                  </td>
                  <td className={`${tdCls} text-ink-2`}>{v.project_slug ? <Link href={`/projects/${v.project_slug}`} className="hover:underline">{v.project_name}</Link> : "Not set"}</td>
                  <td className={tdCls}><CrmStatusBadge status={v.status} /></td>
                  <td className={`${tdCls} text-ink-2`}>{v.assignee ?? "Unassigned"}</td>
                  <td className={`${tdCls} wrap-anywhere max-w-80 text-ink-2`}>{v.feedback ?? v.notes ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager prev={f.page > 1 ? href(view, f.page - 1) : null} next={f.page < pages ? href(view, f.page + 1) : null} />
    </div>
  );
}
