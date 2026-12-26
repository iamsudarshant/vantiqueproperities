import Link from "next/link";
import { redirect } from "next/navigation";
import { TableFilters } from "@/components/admin/TableFilters";
import { Badge, PageHeader, Pager, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { ArrowSquareOut, Certificate, Info } from "@/components/icons";
import { EmptyState, StatusChip } from "@/components/ui";
import { filterHref, filterParams, hasActiveFilters, parseFilters } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { MAHARERA_PORTAL_URL, REGISTRATION_STATUSES, manualQueue, searchRegistrations } from "@/lib/rera-profile/core";
import { STATUS_LABEL } from "@/lib/filters";
import { normalizeReraId, utcSqlToIst } from "@/lib/rera-profile/validate";

export const dynamic = "force-dynamic";

const SPEC = { q: true, dates: true, selects: { status: REGISTRATION_STATUSES, captured: ["yes", "no"] }, sorts: ["captured", "name", "rera"] } as const;

export default async function AdminRera({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const sp = await searchParams;
  const f = parseFilters(sp, SPEC);
  const q = f.q;
  const exact = normalizeReraId(q);
  const filtered = hasActiveFilters(f);
  const rows = await searchRegistrations(q, {
    status: f.sel.status, captured: f.sel.captured as "yes" | "no" | null, from: f.from, to: f.to,
    sort: sp.sort ? f.sort : null, dir: f.dir, page: f.page,
  });
  if (exact && rows.length === 1 && f.page === 1) redirect(`/admin/rera/${exact}`);
  const queue = filtered ? [] : await manualQueue();

  return (
    <div className="space-y-6">
      <PageHeader
        title="RERA capture"
        description="Record MahaRERA project-page values (details, buildings, unit types, parking, professionals, agents, documents) with a source for every section."
      />

      <div className="flex items-start gap-2 rounded-lg border border-line bg-accent-soft p-4 text-sm text-ink-2">
        <Info size={20} aria-hidden className="mt-0.5 shrink-0 text-accent" />
        <p>
          MahaRERA has no public API and does not allow crawling, so nothing is fetched automatically. Open the{" "}
          <a href={MAHARERA_PORTAL_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 font-medium text-accent underline">
            official MahaRERA portal<ArrowSquareOut size={14} aria-hidden /><span className="sr-only"> (opens in a new tab)</span>
          </a>
          , search the RERA ID, and copy the values here. MahaRERA values override other sources; disagreements are logged.
        </p>
      </div>

      <TableFilters
        label="Filter registrations"
        values={filterParams(f)}
        resultLabel={`${rows.length}${rows.length === 50 ? "+" : ""} on this page`}
        fields={[
          { kind: "search", label: "RERA ID or project name", placeholder: "e.g. P51800046272, project, promoter or taluka" },
          { kind: "select", name: "status", label: "Registry status", options: REGISTRATION_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] ?? s })), allLabel: "Any status" },
          { kind: "select", name: "captured", label: "Captured", options: [{ value: "yes", label: "Captured" }, { value: "no", label: "Not captured" }], allLabel: "Any" },
          { kind: "dates", label: "Captured between" },
          { kind: "sort", options: [{ value: "captured", label: "Captured date" }, { value: "name", label: "Project name" }, { value: "rera", label: "RERA ID" }] },
        ]}
      />
      <p className="-mt-3 text-xs text-ink-3">An exact RERA ID opens the capture page. Without filters, recently captured registrations are listed.</p>

      {rows.length === 0 ? (
        <EmptyState icon={Certificate} title={filtered ? "No registrations match these filters" : "Nothing captured yet"}>
          {filtered ? "Check the RERA ID. Only registrations in the imported registry can be captured." : "Search for a RERA ID to start."}
        </EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">{filtered ? "Search results" : "Recently captured"}</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>RERA ID</th>
                <th scope="col" className={thCls}>Project</th>
                <th scope="col" className={thCls}>Status</th>
                <th scope="col" className={thCls}>Promoter</th>
                <th scope="col" className={thCls}>Captured</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => (
                <tr key={r.rera_id}>
                  <td className={`${tdCls} font-mono`}>
                    <Link href={`/admin/rera/${r.rera_id}`} className="font-medium text-accent underline">{r.rera_id}</Link>
                  </td>
                  <td className={tdCls}>{r.registered_name}{r.raw_taluka && <span className="block text-xs text-ink-3">{r.raw_taluka}</span>}</td>
                  <td className={tdCls}><StatusChip status={r.status} /></td>
                  <td className={`${tdCls} text-ink-2`}>{r.promoter_name_raw ?? "Unavailable"}</td>
                  <td className={tdCls}>
                    {r.captured_at ? <Badge tone="verified">{utcSqlToIst(r.captured_at)?.slice(0, 10)}</Badge> : <Badge>Not captured</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager prev={f.page > 1 ? filterHref("/admin/rera", f, { page: f.page - 1 }) : null} next={rows.length === 50 ? filterHref("/admin/rera", f, { page: f.page + 1 }) : null} />

      {!filtered && queue.length > 0 && (
        <SectionCard title="Manual queue" description="Pipeline tasks blocked on MahaRERA (no public API) and not yet captured.">
          <ul className="divide-y divide-line text-sm">
            {queue.map((j) => (
              <li key={j.entity_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <Link href={`/admin/rera/${j.entity_id}`} className="font-mono font-medium text-accent underline">{j.entity_id}</Link>
                <span className="text-ink-2">{j.registered_name ?? "Unknown project"}</span>
                <Badge tone="indicative">{j.error_code ?? j.status}</Badge>
              </li>
            ))}
          </ul>
        </SectionCard>
      )}
    </div>
  );
}
