import Link from "next/link";
import { PageHeader, Pager, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { StageBadge } from "@/components/crm/Badges";
import { AddressBook, Plus } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { filterHref, filterParams, hasActiveFilters, parseFilters, Where } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { BUYER_SORTS, listBuyers } from "@/lib/crm/buyers";
import { assignableStaff } from "@/lib/crm/leads";
import { formatDay, formatIst } from "@/lib/crm/options";
import { LEAD_SOURCES, sourceLabel } from "@/lib/crm/pipeline";
import { canManageCrm } from "@/lib/crm/scope";
import { BUDGET_BANDS } from "@/lib/enquiry-schema";

export const dynamic = "force-dynamic";

const PER_PAGE = 50;
const SORTS = Object.keys(BUYER_SORTS) as (keyof typeof BUYER_SORTS)[];
const SORT_LABEL: Record<keyof typeof BUYER_SORTS, string> = { created: "Created", name: "Name", last_contact: "Last contact", next_follow_up: "Next follow-up" };

/** Buyers / customers (spec §5.1): search, filters, sorting, pagination. Agents see only their own buyers. */
export default async function BuyersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  const manage = canManageCrm(me);
  const sp = await searchParams;
  const staff = manage ? await assignableStaff() : [];
  const f = parseFilters(sp, {
    q: true, dates: true,
    selects: { agent: [...staff.map((s) => String(s.id)), "unassigned"], source: LEAD_SOURCES, budget: BUDGET_BANDS, leads: ["open", "none"] },
    sorts: SORTS,
  });
  const w = new Where();
  if (manage && f.sel.agent === "unassigned") w.add("b.assigned_to IS NULL");
  else if (manage && f.sel.agent) w.add("b.assigned_to = ?", Number(f.sel.agent));
  w.addIf(f.sel.source, "b.lead_source = ?", f.sel.source);
  w.addIf(f.sel.budget, "b.budget_band = ?", f.sel.budget);
  if (f.sel.leads === "open") w.add("EXISTS (SELECT 1 FROM enquiries x WHERE x.buyer_id = b.id AND x.deleted_at IS NULL AND x.stage NOT IN ('won','lost'))");
  if (f.sel.leads === "none") w.add("NOT EXISTS (SELECT 1 FROM enquiries x WHERE x.buyer_id = b.id AND x.deleted_at IS NULL)");
  w.search(["b.full_name", "b.phone", "b.email", "b.whatsapp", "b.preferred_location", "CAST(b.id AS CHAR)"], f.q);
  w.dateRange("b.created_at", f.from, f.to);

  const { rows, total } = await listBuyers(me, {
    where: { sql: w.sql, params: w.params }, sort: (f.sort ?? "created") as keyof typeof BUYER_SORTS, dir: f.dir,
    limit: PER_PAGE, offset: (f.page - 1) * PER_PAGE,
  });
  const pages = Math.ceil(total / PER_PAGE);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Buyers"
        description={
          manage
            ? "One record per buyer, matched by mobile number (or email when there is no number). Website enquiries create or update buyers automatically."
            : "Buyers assigned to you or with a lead assigned to you."
        }
        actions={manage ? <Link href="/admin/buyers/new" className={btn({ variant: "primary" })}><Plus size={20} aria-hidden />Add buyer</Link> : undefined}
      />

      <TableFilters
        label="Filter buyers"
        values={filterParams(f)}
        resultLabel={`${total.toLocaleString("en-IN")} matching buyer${total === 1 ? "" : "s"}`}
        fields={[
          { kind: "search", label: "Search", placeholder: "Name, phone, email, location or #id" },
          ...(manage
            ? [{ kind: "select" as const, name: "agent", label: "Sales agent", options: [{ value: "unassigned", label: "Unassigned" }, ...staff.map((s) => ({ value: String(s.id), label: s.label }))], allLabel: "Anyone" }]
            : []),
          { kind: "select", name: "source", label: "Lead source", options: LEAD_SOURCES.map((s) => ({ value: s, label: sourceLabel(s) })), allLabel: "All sources" },
          { kind: "select", name: "budget", label: "Budget", options: BUDGET_BANDS.map((b) => ({ value: b, label: b })), allLabel: "Any budget" },
          { kind: "select", name: "leads", label: "Leads", options: [{ value: "open", label: "Has an open lead" }, { value: "none", label: "No leads" }], allLabel: "Any" },
          { kind: "dates", label: "Created" },
          { kind: "sort", options: SORTS.map((s) => ({ value: s, label: SORT_LABEL[s] })) },
        ]}
      />

      {rows.length === 0 ? (
        <EmptyState
          icon={AddressBook}
          title={hasActiveFilters(f) ? "No buyers match these filters" : "No buyers yet"}
          action={hasActiveFilters(f) ? <Link href="/admin/buyers" className={btn({ variant: "secondary", size: "sm" })}>Show all</Link> : undefined}
        >
          {manage ? "Buyers are created from website enquiries, or add one by hand." : "Buyers appear here once a lead is assigned to you."}
        </EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Buyers</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Buyer</th>
                <th scope="col" className={thCls}>Contact</th>
                <th scope="col" className={thCls}>Budget / location</th>
                <th scope="col" className={thCls}>Leads</th>
                <th scope="col" className={thCls}>Source</th>
                {manage && <th scope="col" className={thCls}>Agent</th>}
                <th scope="col" className={thCls}>Last contact</th>
                <th scope="col" className={thCls}>Next follow-up</th>
                <th scope="col" className={thCls}>Created</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((b) => (
                <tr key={b.id} data-buyer-row={b.id}>
                  <td className={tdCls}>
                    <Link href={`/admin/buyers/${b.id}`} className="font-semibold text-accent underline">{b.full_name}</Link>
                    <span className="ml-1.5 text-xs text-ink-3">#{b.id}</span>
                  </td>
                  <td className={`${tdCls} text-ink-2`}>
                    {b.phone && <div className="whitespace-nowrap">{b.phone}</div>}
                    {b.email && <div className="wrap-anywhere text-xs">{b.email}</div>}
                  </td>
                  <td className={`${tdCls} text-ink-2`}>
                    <div>{b.budget_band ?? "–"}</div>
                    {b.preferred_location && <div className="text-xs">{b.preferred_location}</div>}
                  </td>
                  <td className={tdCls}>
                    <div className="tabular-nums text-ink">{Number(b.leads)} <span className="text-xs text-ink-3">({Number(b.open_leads)} open)</span></div>
                    {b.latest_stage && <div className="mt-1"><StageBadge stage={b.latest_stage} /></div>}
                  </td>
                  <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{sourceLabel(b.lead_source)}</td>
                  {manage && <td className={`${tdCls} text-ink-2`}>{b.assignee ?? <span className="text-ink-3">Unassigned</span>}</td>}
                  <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatIst(b.last_contact_at)}</td>
                  <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatIst(b.next_follow_up_at)}</td>
                  <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatDay(b.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager
        prev={f.page > 1 ? filterHref("/admin/buyers", f, { page: f.page - 1 }) : null}
        next={f.page < pages ? filterHref("/admin/buyers", f, { page: f.page + 1 }) : null}
      />
    </div>
  );
}
