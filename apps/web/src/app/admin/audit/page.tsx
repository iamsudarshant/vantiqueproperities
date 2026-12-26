import { requireRole } from "@/lib/authz";
import Link from "next/link";
import { PageHeader, Pager, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { ClockCounterClockwise } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { query } from "@/lib/db";
import { filterHref, filterParams, hasActiveFilters, parseFilters, Where } from "@/lib/admin-filters";

export const dynamic = "force-dynamic";

const PER_PAGE = 100;

export default async function AuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const sp = await searchParams;
  // Legacy ?action=<prefix> links keep working.
  const rawAction = Array.isArray(sp.action) ? sp.action[0] : sp.action;
  const action = (rawAction ?? "").replace(/[^a-z_.]/g, "").slice(0, 60);

  const [areas, entities] = await Promise.all([
    query<{ v: string }>("SELECT DISTINCT SUBSTRING_INDEX(action, '.', 1) v FROM audit_log ORDER BY v"),
    query<{ v: string }>("SELECT DISTINCT entity_type v FROM audit_log WHERE entity_type IS NOT NULL ORDER BY v"),
  ]);
  const areaValues = areas.map((a) => a.v).filter(Boolean);
  const entityValues = entities.map((e) => e.v).filter(Boolean);
  const f = parseFilters(sp, { q: true, dates: true, selects: { area: areaValues, entity: entityValues, actor: ["user", "system"] }, sorts: ["newest"] });

  const w = new Where();
  w.addIf(action, "a.action LIKE ?", `${action}%`);
  w.addIf(f.sel.area, "a.action LIKE ?", `${f.sel.area}.%`);
  w.addIf(f.sel.entity, "a.entity_type = ?", f.sel.entity);
  if (f.sel.actor === "user") w.add("a.actor_id IS NOT NULL");
  if (f.sel.actor === "system") w.add("a.actor_id IS NULL");
  w.search(["a.action", "a.entity_type", "a.entity_id", "u.email", "u.phone"], f.q);
  w.dateRange("a.created_at", f.from, f.to);

  const [[{ n }], rows] = await Promise.all([
    query<{ n: number }>(`SELECT COUNT(*) n FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE ${w.sql}`, w.params),
    query<{ id: number; created_at: string; email: string | null; action: string; entity_type: string | null; entity_id: string | null; diff_json: string | null }>(
      `SELECT a.id, a.created_at, COALESCE(u.email, u.phone) email, a.action, a.entity_type, a.entity_id, a.diff_json
         FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE ${w.sql}
        ORDER BY a.id ${f.dir === "asc" ? "ASC" : "DESC"} LIMIT ? OFFSET ?`,
      [...w.params, PER_PAGE, (f.page - 1) * PER_PAGE],
    ),
  ]);
  const total = Number(n);
  const pages = Math.ceil(total / PER_PAGE);
  const keep: Record<string, string> = action ? { action } : {};
  const filtered = hasActiveFilters(f) || !!action;

  return (
    <div className="space-y-6">
      <PageHeader title="Audit log" description="Every change made by editors, admins and imports, newest first." />

      <TableFilters
        label="Filter audit log"
        values={filterParams(f)}
        keep={keep}
        resultLabel={`${total.toLocaleString("en-IN")} entr${total === 1 ? "y" : "ies"}${action ? ` · action starts with “${action}”` : ""}`}
        fields={[
          { kind: "search", label: "Search", placeholder: "Action, entity, id, email or phone" },
          { kind: "select", name: "area", label: "Action area", options: areaValues.map((v) => ({ value: v, label: v })), allLabel: "All areas" },
          { kind: "select", name: "entity", label: "Entity type", options: entityValues.map((v) => ({ value: v, label: v })), allLabel: "All entities" },
          { kind: "select", name: "actor", label: "Actor", options: [{ value: "user", label: "Signed-in user" }, { value: "system", label: "System / CLI" }], allLabel: "Anyone" },
          { kind: "dates", label: "When (UTC)" },
          { kind: "sort", options: [{ value: "newest", label: "Time" }] },
        ]}
      />

      {rows.length === 0 ? (
        <EmptyState icon={ClockCounterClockwise} title={filtered ? "No entries match these filters" : "No audit entries yet"}>
          {filtered ? <Link href="/admin/audit" className="text-accent underline">Reset filters</Link> : "Changes appear here as soon as someone edits data."}
        </EmptyState>
      ) : (
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Audit log entries, page {f.page}</caption>
            <thead>
              <tr>
                <th scope="col" className={thCls}>When (UTC)</th>
                <th scope="col" className={thCls}>Who</th>
                <th scope="col" className={thCls}>Action</th>
                <th scope="col" className={thCls}>Entity</th>
                <th scope="col" className={thCls}>Details</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {rows.map((r) => (
                <tr key={r.id} className="text-xs">
                  <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{r.created_at}</td>
                  <td className={`${tdCls} wrap-anywhere min-w-40`}>{r.email ?? "System / CLI"}</td>
                  <td className={`${tdCls} whitespace-nowrap font-mono`}>{r.action}</td>
                  <td className={`${tdCls} whitespace-nowrap`}>
                    {r.entity_type === "project" ? (
                      <Link className="text-accent underline" href={`/admin/projects/${r.entity_id}`}>Project {r.entity_id}</Link>
                    ) : `${r.entity_type ?? ""} ${r.entity_id ?? ""}`.trim() || "None"}
                  </td>
                  <td className={`${tdCls} min-w-64 max-w-md font-mono text-ink-2`}>
                    {r.diff_json ? (
                      r.diff_json.length > 80 ? (
                        <details>
                          <summary className="truncate">{r.diff_json.slice(0, 80)}…</summary>
                          <pre className="mt-1 whitespace-pre-wrap break-all">{r.diff_json}</pre>
                        </details>
                      ) : <span className="break-all">{r.diff_json}</span>
                    ) : <span className="text-ink-3">None</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Pager
        prev={f.page > 1 ? filterHref("/admin/audit", f, { page: f.page - 1 }, keep) : null}
        next={f.page < pages ? filterHref("/admin/audit", f, { page: f.page + 1 }, keep) : null}
        prevLabel={f.dir === "asc" ? "Previous" : "Newer"}
        nextLabel={f.dir === "asc" ? "Next" : "Older"}
      />
    </div>
  );
}
