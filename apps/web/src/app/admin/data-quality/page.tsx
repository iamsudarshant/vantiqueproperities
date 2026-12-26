import { requireRole } from "@/lib/authz";
import Link from "next/link";
import { PageHeader, Pager, SegmentLinks, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { CaretRight, CheckCircle, ListChecks, Stack } from "@/components/icons";
import { EmptyState, StatusChip } from "@/components/ui";
import { query } from "@/lib/db";
import { formatMonthYear } from "@/lib/format";
import { QA_FLAG_LABELS, qaLabel } from "@/lib/qa-flags";
import { STATUS_LABEL } from "@/lib/filters";
import { filterHref, filterParams, hasActiveFilters, parseFilters, Where } from "@/lib/admin-filters";
import { TableFilters } from "@/components/admin/TableFilters";
import { JobPanel } from "@/components/admin/JobPanel";

export const dynamic = "force-dynamic";

const PAGE = 50;
const REG_STATUSES = Object.keys(STATUS_LABEL);
const FLAG_SORTS: Record<string, string> = {
  rera: "r.rera_id", name: "r.registered_name", completion: "r.proposed_completion", score: "pq.completeness_score", units: "r.total_units",
};

export default async function DataQualityPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireRole("editor");
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const flagRaw = one(sp.flag);
  const flag = flagRaw && flagRaw in QA_FLAG_LABELS ? flagRaw : null;
  const view = one(sp.view) === "phases" ? "phases" : "flags";

  // One SUM per known flag: portable across MariaDB 10.4 (no JSON_TABLE) and MySQL 8.
  const flagKeys = Object.keys(QA_FLAG_LABELS);
  const [sums] = await query<Record<string, number>>(
    `SELECT ${flagKeys.map((_, i) => `SUM(FIND_IN_SET(?, qa_flags) > 0) AS f${i}`).join(", ")} FROM rera_registrations`,
    flagKeys,
  );
  const counts = flagKeys
    .map((f, i) => ({ flag: f, n: Number(sums?.[`f${i}`] ?? 0) }))
    .filter((c) => c.n > 0)
    .sort((a, b) => b.n - a.n);

  const districts = view === "flags" && flag
    ? (await query<{ d: string }>("SELECT DISTINCT raw_district d FROM rera_registrations WHERE FIND_IN_SET(?, qa_flags) > 0 AND raw_district IS NOT NULL ORDER BY d", [flag])).map((x) => x.d)
    : [];
  const ff = parseFilters(sp, {
    q: true, dates: true, score: { min: 0, max: 100 },
    selects: { status: REG_STATUSES, district: districts },
    sorts: Object.keys(FLAG_SORTS), defaultDir: "asc",
  });
  const fw = new Where("FIND_IN_SET(?, r.qa_flags) > 0", [flag]);
  fw.addIf(ff.sel.status, "r.status = ?", ff.sel.status);
  fw.addIf(ff.sel.district, "r.raw_district = ?", ff.sel.district);
  fw.search(["r.rera_id", "r.registered_name", "r.promoter_name_raw", "r.pincode", "r.raw_taluka"], ff.q);
  fw.dateRange("r.proposed_completion", ff.from, ff.to);
  fw.range("pq.completeness_score", ff.min, ff.max);
  const FROM = "rera_registrations r LEFT JOIN projects p ON p.id = r.project_id LEFT JOIN project_quality pq ON pq.rera_id = r.rera_id";
  const [flagMatching] = flag ? await query<{ n: number }>(`SELECT COUNT(*) n FROM ${FROM} WHERE ${fw.sql}`, fw.params) : [{ n: 0 }];
  const matching = Number(flagMatching?.n ?? 0);
  const page = ff.page;
  const flagPages = Math.ceil(matching / PAGE);
  const rows = flag
    ? await query<{ rera_id: string; registered_name: string; promoter: string | null; status: string; raw_district: string; raw_taluka: string; pincode: string | null; proposed_completion: string | null; total_units: number | null; slug: string; score: number | null }>(
        `SELECT r.rera_id, r.registered_name, r.promoter_name_raw promoter, r.status, r.raw_district, r.raw_taluka, r.pincode,
                r.proposed_completion, r.total_units, p.slug, pq.completeness_score score
           FROM ${FROM}
          WHERE ${fw.sql} ORDER BY ${FLAG_SORTS[ff.sort ?? "rera"]} ${ff.dir === "asc" ? "ASC" : "DESC"}, r.rera_id LIMIT ? OFFSET ?`,
        [...fw.params, PAGE, (page - 1) * PAGE],
      )
    : [];

  // Phase-group view: search + registrations-per-group range.
  const pf = parseFilters(sp, { q: true, score: { min: 2, max: 1000 } });
  const pw = new Where("r.developer_id IS NOT NULL");
  pw.search(["r.registered_name", "r.promoter_name_raw", "r.pincode", "r.rera_id"], pf.q);
  const having = ["n > 1"];
  const havingParams: number[] = [];
  if (pf.min != null) {
    having.push("n >= ?");
    havingParams.push(pf.min);
  }
  if (pf.max != null) {
    having.push("n <= ?");
    havingParams.push(pf.max);
  }

  // Candidate phase groups: same promoter + same normalized name + same pincode, several registrations.
  const phaseGroups =
    view === "phases"
      ? await query<{ name_key: string; promoter: string; pincode: string; n: number; ids: string; names: string }>(
          `SELECT UPPER(REGEXP_REPLACE(r.registered_name, '[^A-Za-z0-9]', '')) name_key, MIN(r.promoter_name_raw) promoter,
                  r.pincode, COUNT(*) n, GROUP_CONCAT(r.rera_id ORDER BY r.registration_date SEPARATOR ', ') ids,
                  MIN(r.registered_name) names
             FROM rera_registrations r
            WHERE ${pw.sql}
            GROUP BY name_key, r.developer_id, r.pincode HAVING ${having.join(" AND ")} ORDER BY n DESC, names LIMIT 200`,
          [...pw.params, ...havingParams],
        )
      : [];

  const flagTotal = counts.find((c) => c.flag === flag)?.n ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Data quality"
        description="Registry rows with data-quality flags, and registrations that may be phases of one project. Flags stay on the records; nothing is changed automatically."
      />

      <JobPanel kinds={["quality.score"]} user={user} title="Quality scores" description="Recompute completeness scores and reconcile open conflicts (npm run quality:score) in the background." />

      <SegmentLinks
        label="Data quality views"
        items={[
          { href: "/admin/data-quality", label: "Flags", active: view === "flags" },
          { href: "/admin/data-quality?view=phases", label: "Possible phase groups", active: view === "phases" },
        ]}
      />

      {view === "flags" && (
        <>
          {counts.length === 0 ? (
            <EmptyState icon={CheckCircle} title="No data-quality flags">
              No registration currently carries a flag. Flags are added during each import.
            </EmptyState>
          ) : (
            <section aria-labelledby="flags-title" className="space-y-3">
              <h2 id="flags-title" className="text-lg font-semibold text-ink">Flags</h2>
              <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {counts.map((c) => {
                  const active = flag === c.flag;
                  return (
                    <li key={c.flag}>
                      <Link
                        href={`/admin/data-quality?flag=${c.flag}`}
                        aria-current={active ? "page" : undefined}
                        className={`tap flex items-center justify-between gap-3 rounded-lg border bg-surface px-4 py-3 text-sm transition-colors duration-150 hover:border-accent hover:shadow-sm ${active ? "border-accent ring-2 ring-accent/20" : "border-line"}`}
                      >
                        <span className="font-medium text-ink">{qaLabel(c.flag)}</span>
                        <span className="flex items-center gap-1 tabular-nums text-ink-2">
                          {c.n.toLocaleString("en-IN")}
                          <CaretRight size={16} aria-hidden className="text-ink-3" />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {flag ? (
            <section className="space-y-3" aria-labelledby="flag-rows-title">
              <h2 id="flag-rows-title" className="text-lg font-semibold text-ink">
                {qaLabel(flag)}{" "}
                <span className="text-sm font-normal text-ink-3">
                  (<span className="tabular-nums">{flagTotal.toLocaleString("en-IN")}</span> registrations · page <span className="tabular-nums">{page}</span>)
                </span>
              </h2>
              <TableFilters
                label="Filter flagged registrations"
                values={filterParams(ff)}
                keep={{ flag }}
                resultLabel={`${matching.toLocaleString("en-IN")} matching registration(s)`}
                fields={[
                  { kind: "search", label: "Search", placeholder: "RERA ID, name, promoter, pincode" },
                  { kind: "select", name: "status", label: "Registry status", options: REG_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })), allLabel: "All statuses" },
                  { kind: "select", name: "district", label: "District", options: districts.map((d) => ({ value: d, label: d })), allLabel: "All districts" },
                  { kind: "range", label: "Quality score (0-100)", min: 0, max: 100, step: 1 },
                  { kind: "dates", label: "Proposed completion" },
                  { kind: "sort", options: [{ value: "rera", label: "RERA ID" }, { value: "name", label: "Name" }, { value: "completion", label: "Completion" }, { value: "score", label: "Quality score" }, { value: "units", label: "Units" }] },
                ]}
              />
              {rows.length === 0 ? (
                hasActiveFilters(ff) ? (
                  <EmptyState icon={ListChecks} title="No registrations match these filters">Try a wider score or date range, or reset the filters.</EmptyState>
                ) : (
                  <EmptyState icon={ListChecks} title="No rows on this page" action={<Link className="text-sm font-medium text-accent underline" href={`?flag=${flag}`}>Back to page 1</Link>}>
                    This flag has fewer registrations than this page number needs.
                  </EmptyState>
                )
              ) : (
                <div className={tableWrapCls}>
                  <table className={tableCls}>
                    <caption className="sr-only">{qaLabel(flag)}, page {page}</caption>
                    <thead>
                      <tr>
                        <th scope="col" className={thCls}>RERA ID</th>
                        <th scope="col" className={thCls}>Name (as registered)</th>
                        <th scope="col" className={thCls}>Promoter</th>
                        <th scope="col" className={thCls}>Status</th>
                        <th scope="col" className={thCls}>District / taluka</th>
                        <th scope="col" className={thCls}>Pincode</th>
                        <th scope="col" className={thCls}>Completion</th>
                        <th scope="col" className={`${thCls} text-right`}>Units</th>
                        <th scope="col" className={`${thCls} text-right`}>Quality</th>
                      </tr>
                    </thead>
                    <tbody className={tbodyCls}>
                      {rows.map((r) => (
                        <tr key={r.rera_id}>
                          <td className={`${tdCls} whitespace-nowrap font-mono text-xs`}>{r.rera_id}</td>
                          <td className={`${tdCls} min-w-48 text-ink`}>{r.registered_name}</td>
                          <td className={`${tdCls} min-w-40 text-ink-2`}>{r.promoter ?? <em className="text-ink-3">Unavailable</em>}</td>
                          <td className={tdCls}><StatusChip status={r.status} /></td>
                          <td className={`${tdCls} text-ink-2`}>{r.raw_district} / {r.raw_taluka}</td>
                          <td className={`${tdCls} tabular-nums`}>{r.pincode ?? "Unavailable"}</td>
                          <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{formatMonthYear(r.proposed_completion)}</td>
                          <td className={`${tdCls} text-right tabular-nums`}>{r.total_units != null ? Number(r.total_units).toLocaleString("en-IN") : "Unavailable"}</td>
                          <td className={`${tdCls} text-right tabular-nums`}>{r.score != null ? Number(r.score) : "–"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <Pager
                prev={page > 1 ? filterHref("/admin/data-quality", ff, { page: page - 1 }, { flag }) : null}
                next={page < flagPages ? filterHref("/admin/data-quality", ff, { page: page + 1 }, { flag }) : null}
              />
            </section>
          ) : (
            counts.length > 0 && <p className="text-sm text-ink-2">Choose a flag above to list the affected registrations.</p>
          )}
        </>
      )}

      {view === "phases" && (
        <section className="space-y-3" aria-labelledby="phases-title">
          <div>
            <h2 id="phases-title" className="text-lg font-semibold text-ink">Possible phase groups</h2>
            <p className="mt-0.5 max-w-3xl text-sm text-ink-2">
              Same promoter, same name and same pincode under several RERA IDs: usually phases or wings of one project.
              They are <strong>not merged automatically</strong>; an editor groups them from the project page.
            </p>
          </div>
          <TableFilters
            label="Filter phase groups"
            values={filterParams(pf)}
            keep={{ view: "phases" }}
            resultLabel={`${phaseGroups.length.toLocaleString("en-IN")} group(s)${phaseGroups.length === 200 ? " (first 200)" : ""}`}
            fields={[
              { kind: "search", label: "Search", placeholder: "Name, promoter, pincode or RERA ID" },
              { kind: "range", label: "Registrations per group", min: 2, max: 1000, step: 1 },
            ]}
          />
          {phaseGroups.length === 0 ? (
            <EmptyState icon={Stack} title="No possible phase groups">
              No promoter has several registrations with the same name and pincode.
            </EmptyState>
          ) : (
            <div className={tableWrapCls}>
              <table className={tableCls}>
                <caption className="sr-only">Possible phase groups</caption>
                <thead>
                  <tr>
                    <th scope="col" className={thCls}>Name</th>
                    <th scope="col" className={thCls}>Promoter</th>
                    <th scope="col" className={thCls}>Pincode</th>
                    <th scope="col" className={`${thCls} text-right`}>Registrations</th>
                    <th scope="col" className={thCls}>RERA IDs</th>
                  </tr>
                </thead>
                <tbody className={tbodyCls}>
                  {phaseGroups.map((g) => (
                    <tr key={`${g.name_key}-${g.pincode}-${g.ids}`}>
                      <td className={`${tdCls} min-w-48 text-ink`}>{g.names}</td>
                      <td className={`${tdCls} min-w-40 text-ink-2`}>{g.promoter}</td>
                      <td className={`${tdCls} tabular-nums`}>{g.pincode ?? "Unavailable"}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{Number(g.n).toLocaleString("en-IN")}</td>
                      <td className={`${tdCls} min-w-56 font-mono text-xs`}>{g.ids}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
