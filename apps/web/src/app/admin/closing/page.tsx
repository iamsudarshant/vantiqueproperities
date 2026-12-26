import Link from "next/link";
import { PageHeader, Pager, SegmentLinks, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { CrmStatusBadge } from "@/components/crm/Badges";
import { SealCheck } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { parseFilters } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { listClosings } from "@/lib/crm/closing";
import { formatDay, istToday } from "@/lib/crm/options";

export const dynamic = "force-dynamic";
const PER_PAGE = 50;

/** Documentation & closing (spec §6.1 column 6): open closings and won deals with their checklist progress. */
export default async function ClosingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  const sp = await searchParams;
  const view = (Array.isArray(sp.view) ? sp.view[0] : sp.view) === "won" ? "won" : "open";
  const f = parseFilters(sp, {});
  const { rows, total } = await listClosings(me, view, { limit: PER_PAGE, offset: (f.page - 1) * PER_PAGE });
  const pages = Math.ceil(total / PER_PAGE);
  const today = istToday();
  const href = (v: string, page?: number) => `/admin/closing?view=${v}${page && page > 1 ? `&page=${page}` : ""}`;
  return (
    <div className="space-y-6">
      <PageHeader title="Documentation & closing" description="Document, verification, booking, agreement and payment status per deal. Status only: no files or ID numbers are stored." />
      <SegmentLinks label="Closing views" items={[{ href: href("open"), label: "In closing", active: view === "open" }, { href: href("won"), label: "Won", active: view === "won" }]} />
      {rows.length === 0 ? (
        <EmptyState icon={SealCheck} title={view === "open" ? "No leads in closing" : "No won deals yet"}>Move a lead to Documentation &amp; closing to track its paperwork.</EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Closing</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Lead</th><th scope="col" className={thCls}>Documents</th><th scope="col" className={thCls}>Verification</th>
                <th scope="col" className={thCls}>Booking</th><th scope="col" className={thCls}>Agreement</th><th scope="col" className={thCls}>Payment</th>
                <th scope="col" className={thCls}>Expected</th><th scope="col" className={thCls}>Closed</th><th scope="col" className={thCls}>Agent</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => {
                const late = view === "open" && r.expected_closing_date && r.expected_closing_date < today && !r.actual_closing_date;
                return (
                  <tr key={r.id}>
                    <td className={tdCls}>
                      <Link href={`/admin/leads/${r.id}#closing`} className="font-medium text-accent underline">{r.name}</Link>
                      <div className="text-xs text-ink-2">{r.project_name ?? "General"}</div>
                    </td>
                    <td className={`${tdCls} tabular-nums`}>{r.docs_total ? `${r.docs_done}/${r.docs_total} verified` : "Not started"}</td>
                    <td className={tdCls}>{r.verification_status ? <CrmStatusBadge status={r.verification_status} /> : "—"}</td>
                    <td className={tdCls}>{r.booking_status ? <CrmStatusBadge status={r.booking_status} /> : "—"}</td>
                    <td className={tdCls}>{r.agreement_status ? <CrmStatusBadge status={r.agreement_status} /> : "—"}</td>
                    <td className={tdCls}>{r.payment_status ? <CrmStatusBadge status={r.payment_status} /> : "—"}</td>
                    <td className={`${tdCls} whitespace-nowrap ${late ? "font-semibold text-danger" : "text-ink-2"}`}>{late ? "Overdue · " : ""}{formatDay(r.expected_closing_date)}</td>
                    <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatDay(r.actual_closing_date)}</td>
                    <td className={`${tdCls} text-ink-2`}>{r.assignee ?? "Unassigned"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <Pager prev={f.page > 1 ? href(view, f.page - 1) : null} next={f.page < pages ? href(view, f.page + 1) : null} />
    </div>
  );
}
