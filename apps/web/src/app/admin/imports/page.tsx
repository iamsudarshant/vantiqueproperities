import { requireRole } from "@/lib/authz";
import Link from "next/link";
import { ImportStatusBadge, PageHeader, Pager, capitalize, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { FileCsv, Info } from "@/components/icons";
import { filterHref, filterParams, hasActiveFilters, parseFilters, Where } from "@/lib/admin-filters";
import { EmptyState } from "@/components/ui";
import { getCurrentUser, hasRole } from "@/lib/auth";
import { query } from "@/lib/db";
import { UploadForm } from "./ImportForms";

export const dynamic = "force-dynamic";

const n = (v: string | null) => Number(v ?? 0).toLocaleString("en-IN");

const PER_PAGE = 50;
const STATUSES = ["uploaded", "dry_run", "published", "failed"] as const;
const KINDS = ["maharera_csv", "xlsx_generic"] as const;
const SORTS: Record<string, string> = { created: "i.id", file: "i.file_name", status: "i.status" };

export default async function ImportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const f = parseFilters(await searchParams, { q: true, dates: true, selects: { status: STATUSES, kind: KINDS }, sorts: ["created", "file", "status"] });
  const w = new Where();
  w.addIf(f.sel.status, "i.status = ?", f.sel.status);
  w.addIf(f.sel.kind, "i.kind = ?", f.sel.kind);
  w.search(["i.file_name", "u.email", "u.phone", "CAST(i.id AS CHAR)"], f.q);
  w.dateRange("i.created_at", f.from, f.to);
  const [{ n: matching }] = await query<{ n: number }>(`SELECT COUNT(*) n FROM imports i LEFT JOIN users u ON u.id = i.created_by WHERE ${w.sql}`, w.params);
  const total = Number(matching);
  const pages = Math.ceil(total / PER_PAGE);
  const user = await getCurrentUser();
  const isAdmin = hasRole(user, "admin");
  const imports = await query<{
    id: number; file_name: string; status: string; created_at: string; email: string | null;
    in_scope: string | null; new_regs: string | null; changed: string | null; as_of: string | null;
  }>(
    `SELECT i.id, i.file_name, i.status, i.created_at, COALESCE(u.email, u.phone) email,
            JSON_UNQUOTE(JSON_EXTRACT(i.stats_json,'$.inScope')) in_scope,
            JSON_UNQUOTE(JSON_EXTRACT(i.stats_json,'$.newRegistrations')) new_regs,
            JSON_UNQUOTE(JSON_EXTRACT(i.stats_json,'$.changedRegistrations')) changed,
            JSON_UNQUOTE(JSON_EXTRACT(i.stats_json,'$.asOf')) as_of
       FROM imports i LEFT JOIN users u ON u.id = i.created_by WHERE ${w.sql}
      ORDER BY ${SORTS[f.sort ?? "created"]} ${f.dir === "asc" ? "ASC" : "DESC"}, i.id DESC LIMIT ? OFFSET ?`,
    [...w.params, PER_PAGE, (f.page - 1) * PER_PAGE],
  );

  return (
    <div className="space-y-6">
      <PageHeader
        title="Imports"
        description="Upload the MahaRERA registry CSV, check the dry run, then publish. Records missing from a snapshot are flagged, never deleted."
      />

      {isAdmin ? (
        <UploadForm />
      ) : (
        <p className="flex items-start gap-2 rounded-lg border border-line bg-surface p-4 text-sm text-ink-2">
          <Info size={20} aria-hidden className="shrink-0 text-ink-3" />
          Only admins can upload and publish imports. You can review every dry run and its results below.
        </p>
      )}

      <section className="space-y-3" aria-labelledby="history-title">
        <h2 id="history-title" className="text-lg font-semibold text-ink">History</h2>
        <TableFilters
          label="Filter imports"
          values={filterParams(f)}
          resultLabel={`${total.toLocaleString("en-IN")} import(s)`}
          fields={[
            { kind: "search", label: "Search", placeholder: "File name, uploader or #id" },
            { kind: "select", name: "status", label: "Status", options: STATUSES.map((s) => ({ value: s, label: capitalize(s) })), allLabel: "All statuses" },
            { kind: "select", name: "kind", label: "Kind", options: KINDS.map((k) => ({ value: k, label: k === "maharera_csv" ? "MahaRERA CSV" : "Generic XLSX" })), allLabel: "All kinds" },
            { kind: "dates", label: "Created (UTC)" },
            { kind: "sort", options: [{ value: "created", label: "Created" }, { value: "file", label: "File name" }, { value: "status", label: "Status" }] },
          ]}
        />
        {imports.length === 0 && hasActiveFilters(f) ? (
          <EmptyState icon={FileCsv} title="No imports match these filters">Try another status or date range, or reset the filters.</EmptyState>
        ) : imports.length === 0 ? (
          <EmptyState icon={FileCsv} title="No imports yet">
            {isAdmin ? "Upload the registry CSV above to stage the first dry run." : "An admin needs to upload the registry CSV first."}
          </EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Registry imports, newest first</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Import</th>
                  <th scope="col" className={thCls}>File</th>
                  <th scope="col" className={thCls}>Snapshot</th>
                  <th scope="col" className={`${thCls} text-right`}>In scope</th>
                  <th scope="col" className={`${thCls} text-right`}>New</th>
                  <th scope="col" className={`${thCls} text-right`}>Changed</th>
                  <th scope="col" className={thCls}>Status</th>
                  <th scope="col" className={thCls}>By</th>
                  <th scope="col" className={thCls}>Created (UTC)</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {imports.map((i) => (
                  <tr key={i.id}>
                    <td className={tdCls}>
                      <Link className="font-medium text-accent underline tabular-nums" href={`/admin/imports/${i.id}`}>#{i.id}</Link>
                    </td>
                    <td className={`${tdCls} wrap-anywhere min-w-48 text-ink`}>{i.file_name}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums text-ink-2`}>{i.as_of ?? "Unavailable"}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{n(i.in_scope)}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{n(i.new_regs)}</td>
                    <td className={`${tdCls} text-right tabular-nums`}>{n(i.changed)}</td>
                    <td className={tdCls}><ImportStatusBadge status={i.status} /></td>
                    <td className={`${tdCls} text-ink-2`}>{i.email ?? "CLI"}</td>
                    <td className={`${tdCls} whitespace-nowrap tabular-nums text-ink-2`}>{i.created_at}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager prev={f.page > 1 ? filterHref("/admin/imports", f, { page: f.page - 1 }) : null} next={f.page < pages ? filterHref("/admin/imports", f, { page: f.page + 1 }) : null} />
      </section>
    </div>
  );
}
