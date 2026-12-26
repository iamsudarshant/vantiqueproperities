import Link from "next/link";
import { Badge, PageHeader, Pager, SegmentLinks, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Stat } from "@/components/admin/Stat";
import { TableFilters } from "@/components/admin/TableFilters";
import { Buildings, UsersThree, Warning } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { filterHref, filterParams, hasActiveFilters, parseFilters } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { PAGE_SIZE, PROMOTER_TYPES, REGISTRY_STATUSES, promoterCounts, searchPromoters, type PromoterFilter } from "@/lib/entities/admin";
import { riskFlagsFromColumn } from "@/lib/entities/risk";
import { TypeBadge, RegistryBadge } from "./badges";

export const dynamic = "force-dynamic";

const FILTERS: { key: PromoterFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "company", label: "Companies" },
  { key: "llp", label: "LLPs" },
  { key: "grouped", label: "In a group" },
  { key: "registry_done", label: "CIN on file" },
  { key: "risk", label: "Risk flags" },
];

const TYPE_LABEL: Record<string, string> = {
  company: "Company", llp: "LLP", partnership: "Partnership", proprietorship: "Proprietorship", individual: "Individual",
  government: "Government", trust: "Trust", society: "Society", other: "Other",
};
const REGISTRY_LABEL: Record<string, string> = { pending: "Pending", done: "Done (CIN on file)", not_found: "Not found", not_applicable: "Not applicable", blocked: "Blocked" };
const SPEC = {
  q: true, selects: { type: PROMOTER_TYPES, registry: REGISTRY_STATUSES }, score: { min: 0, max: 100_000 }, sorts: ["projects", "name", "id"],
} as const;

export default async function AdminPromoters({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const sp = await searchParams;
  const fp = parseFilters(sp, SPEC);
  const q = fp.q;
  const fRaw = Array.isArray(sp.f) ? sp.f[0] : sp.f;
  const filter = (FILTERS.find((f) => f.key === fRaw)?.key ?? "all") as PromoterFilter;
  const page = fp.page;
  const keep: Record<string, string> = filter === "all" ? {} : { f: filter };
  const [rows, counts] = await Promise.all([
    searchPromoters(q, filter, page, {
      type: fp.sel.type, registry: fp.sel.registry, minProjects: fp.min, maxProjects: fp.max,
      sort: sp.sort ? fp.sort : null, dir: fp.dir,
    }),
    promoterCounts(),
  ]);
  const qs = (p: number, f: PromoterFilter = filter) => filterHref("/admin/promoters", fp, { page: p, f: f === "all" ? null : f });
  const filtered = hasActiveFilters(fp);
  const countOf: Record<PromoterFilter, number> = {
    all: counts.total, company: counts.company, llp: counts.llp, grouped: counts.grouped, registry_done: counts.registryDone, risk: counts.risk,
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Promoters"
        description="Legal entities behind RERA registrations. Spelling variants and related companies are linked into groups with recorded evidence; corporate registry details are entered here from documents (the MCA portal is CAPTCHA-gated)."
        actions={
          <Link href="/admin/promoters/brands" className={btn({ variant: "secondary" })}>
            <UsersThree size={20} aria-hidden />
            Brands and suggestions
          </Link>
        }
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Promoter rows" value={counts.total} icon={Buildings} />
        <Stat label="Unique legal entities" value={counts.entities || "Not run"} hint={counts.lastRun ? `Resolver run #${counts.lastRun.id}` : "Run npm run entities:resolve"} icon={UsersThree} tone="accent" />
        <Stat label="Groups" value={counts.groups} hint={`${counts.grouped.toLocaleString("en-IN")} rows linked`} icon={UsersThree} />
        <Stat label="Risk flagged" value={counts.risk} icon={Warning} tone={counts.risk ? "indicative" : "default"} />
      </div>

      <TableFilters
        label="Filter promoters"
        values={filterParams(fp)}
        keep={keep}
        resultLabel={`${rows.length.toLocaleString("en-IN")}${rows.length === PAGE_SIZE ? "+" : ""} on this page`}
        fields={[
          { kind: "search", label: "Search promoters", placeholder: "Name, exact CIN/LLPIN, RERA number or #id" },
          { kind: "select", name: "type", label: "Type", options: PROMOTER_TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] })), allLabel: "All types" },
          { kind: "select", name: "registry", label: "Registry status", options: REGISTRY_STATUSES.map((r) => ({ value: r, label: REGISTRY_LABEL[r] })), allLabel: "Any status" },
          { kind: "range", label: "Registrations", min: 0, max: 100000, step: 1 },
          { kind: "sort", options: [{ value: "projects", label: "Registrations" }, { value: "name", label: "Name" }, { value: "id", label: "Id" }] },
        ]}
      />

      <SegmentLinks label="Filter promoters" items={FILTERS.map((f) => ({ href: qs(1, f.key), label: f.label, active: f.key === filter, count: countOf[f.key] }))} />

      {rows.length === 0 ? (
        <EmptyState
          icon={Buildings}
          title={q ? `No promoters match “${q}”` : "No promoters in this view"}
          action={filtered || filter !== "all" ? <Link href="/admin/promoters" className={btn({ variant: "secondary", size: "sm" })}>Clear search</Link> : undefined}
        >
          {q ? "Check the spelling, or search by an exact CIN or RERA number." : "Promoters are created when a registry import is published."}
        </EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Promoters{q ? ` matching ${q}` : ""}, page {page}</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>Promoter</th>
                <th scope="col" className={thCls}>Type</th>
                <th scope="col" className={`${thCls} text-right`}>Registrations</th>
                <th scope="col" className={thCls}>CIN / LLPIN</th>
                <th scope="col" className={thCls}>Group</th>
                <th scope="col" className={thCls}>Risk</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => {
                const flags = riskFlagsFromColumn(r.risk_flags);
                return (
                  <tr key={r.id}>
                    <td className={`${tdCls} min-w-64`}>
                      <Link href={`/admin/promoters/${r.id}`} className="font-medium text-accent underline">{r.legal_name}</Link>
                      <span className="ml-1 text-xs tabular-nums text-ink-3">#{r.id}</span>
                    </td>
                    <td className={tdCls}><TypeBadge type={r.promoter_type} /></td>
                    <td className={`${tdCls} text-right tabular-nums`}>{r.projects}</td>
                    <td className={`${tdCls} whitespace-nowrap`}>
                      {r.cin_or_llpin ? <span className="font-mono text-xs">{r.cin_or_llpin}</span> : <RegistryBadge status={r.registry_status} />}
                    </td>
                    <td className={`${tdCls} min-w-40 text-ink-2`}>{r.group_name ?? <span className="text-ink-3">None</span>}</td>
                    <td className={tdCls}>
                      {flags.length ? <Badge tone="indicative">{flags.length} flag{flags.length > 1 ? "s" : ""}</Badge> : <span className="text-xs text-ink-3">None</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Pager prev={page > 1 ? qs(page - 1) : null} next={rows.length === PAGE_SIZE ? qs(page + 1) : null} />
    </div>
  );
}
