import Link from "next/link";
import { PageHeader, Pager, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { CrmStatusBadge, PriorityBadge } from "@/components/crm/Badges";
import { Handshake } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { parseFilters, filterHref } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { listNegotiations } from "@/lib/crm/negotiations";
import { formatIst } from "@/lib/crm/options";
import { daysSince } from "@/lib/crm/pipeline";
import { formatInr } from "@/lib/format";

export const dynamic = "force-dynamic";
const PER_PAGE = 50;

/** Leads in Negotiation / offer (spec §6.1 column 5) with their latest offer. Record updates on the lead page. */
export default async function NegotiationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  const f = parseFilters(await searchParams, {});
  const { rows, total } = await listNegotiations(me, { limit: PER_PAGE, offset: (f.page - 1) * PER_PAGE });
  const pages = Math.ceil(total / PER_PAGE);
  return (
    <div className="space-y-6">
      <PageHeader title="Negotiations" description="Leads in Negotiation / offer and their latest position. Every update is kept in the lead's negotiation history." />
      {rows.length === 0 ? (
        <EmptyState icon={Handshake} title="No leads in negotiation">Recording an offer on a lead moves it here.</EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Negotiations</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Lead</th><th scope="col" className={thCls}>Project</th><th scope="col" className={thCls}>Offer status</th>
                <th scope="col" className={thCls}>Offered</th><th scope="col" className={thCls}>Expected</th><th scope="col" className={thCls}>Last update</th>
                <th scope="col" className={thCls}>Agent</th><th scope="col" className={thCls}>In stage</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className={tdCls}>
                    <Link href={`/admin/leads/${r.id}#negotiation`} className="font-medium text-accent underline">{r.name}</Link>
                    <div className="mt-1"><PriorityBadge priority={r.priority} /></div>
                  </td>
                  <td className={`${tdCls} text-ink-2`}>{r.project_name ?? "General"}</td>
                  <td className={tdCls}>{r.offer_status ? <CrmStatusBadge status={r.offer_status} /> : <span className="text-ink-3">No offer yet</span>}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>{r.offered_price ? formatInr(r.offered_price) : "—"}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>{r.expected_price ? formatInr(r.expected_price) : "—"}</td>
                  <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatIst(r.last_offer_at)}<span className="block text-xs text-ink-3">{r.offers} update{r.offers === 1 ? "" : "s"}</span></td>
                  <td className={`${tdCls} text-ink-2`}>{r.assignee ?? "Unassigned"}</td>
                  <td className={`${tdCls} tabular-nums text-ink-2`}>{daysSince(r.stage_changed_at) ?? "—"} d</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager prev={f.page > 1 ? filterHref("/admin/negotiations", f, { page: f.page - 1 }) : null} next={f.page < pages ? filterHref("/admin/negotiations", f, { page: f.page + 1 }) : null} />
    </div>
  );
}
