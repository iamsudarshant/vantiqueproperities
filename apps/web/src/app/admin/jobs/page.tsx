import { Badge, PageHeader, Pager, SectionCard, capitalize, tableCls, tableWrapCls, tbodyCls, tdCls, thCls, type BadgeTone } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { Play } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { JOB_KIND_KEYS, JOB_KINDS } from "@/lib/jobs/kinds";
import { listJobs } from "@/lib/jobs/store";

export const dynamic = "force-dynamic";
export const metadata = { title: "Jobs" };

const PER_PAGE = 50;
const STATUSES = ["queued", "running", "done", "failed"] as const;
const TONE: Record<string, BadgeTone> = { queued: "info", running: "indicative", done: "verified", failed: "danger" };
const SPEC = { q: true, dates: true, selects: { kind: JOB_KIND_KEYS, status: STATUSES }, sorts: ["created", "started", "finished", "kind"] } as const;

export default async function JobsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireRole("editor");
  const f = parseFilters(await searchParams, SPEC);
  let data: Awaited<ReturnType<typeof listJobs>> = { rows: [], total: 0 };
  let missing = false;
  try {
    data = await listJobs(f, PER_PAGE);
  } catch {
    missing = true;
  }
  const pages = Math.ceil(data.total / PER_PAGE);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Jobs"
        description="Background runs started with “Run now” on the admin pages. Each kind maps to fixed npm scripts (no free-form commands); one run per kind at a time. Logs keep the last ~16 KB with secrets redacted."
      />
      <SectionCard title="Recent jobs">
        <TableFilters
          label="Filter jobs"
          values={filterParams(f)}
          resultLabel={`${data.total.toLocaleString("en-IN")} job(s)`}
          fields={[
            { kind: "search", label: "Search", placeholder: "Kind, requester or #id" },
            { kind: "select", name: "kind", label: "Kind", options: JOB_KIND_KEYS.map((k) => ({ value: k, label: JOB_KINDS[k].label })), allLabel: "All kinds" },
            { kind: "select", name: "status", label: "Status", options: STATUSES.map((s) => ({ value: s, label: capitalize(s) })), allLabel: "All statuses" },
            { kind: "dates", label: "Requested" },
            { kind: "sort", options: [{ value: "created", label: "Requested" }, { value: "started", label: "Started" }, { value: "finished", label: "Finished" }, { value: "kind", label: "Kind" }] },
          ]}
        />
        {missing ? (
          <EmptyState icon={Play} title="Jobs table missing">Run <code>npm run db:migrate</code> (migration 026).</EmptyState>
        ) : data.rows.length === 0 ? (
          <EmptyState icon={Play} title="No jobs match">Start one with “Run now” on Enrichment, Assets, Legal, Market, Location review, Pipeline, Data quality or Health.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Recent jobs</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>#</th>
                  <th scope="col" className={thCls}>Kind</th>
                  <th scope="col" className={thCls}>Status</th>
                  <th scope="col" className={thCls}>Requested</th>
                  <th scope="col" className={thCls}>Started / finished (UTC)</th>
                  <th scope="col" className={thCls}>Log tail</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {data.rows.map((j) => (
                  <tr key={j.id}>
                    <td className={`${tdCls} tabular-nums`}>{j.id}</td>
                    <td className={`${tdCls} min-w-48`}>
                      <span className="font-medium text-ink">{(JOB_KINDS as Record<string, { label: string }>)[j.kind]?.label ?? j.kind}</span>
                      <span className="block font-mono text-xs text-ink-3">{j.kind}{j.argsJson && j.argsJson !== "{}" ? ` ${j.argsJson}` : ""}</span>
                    </td>
                    <td className={tdCls}>
                      <Badge tone={TONE[j.status] ?? "neutral"}>{capitalize(j.status)}</Badge>
                      {j.exitCode != null && <span className="ml-1 text-xs tabular-nums text-ink-3">exit {j.exitCode}</span>}
                    </td>
                    <td className={`${tdCls} text-xs text-ink-2`}>{j.createdAt}<span className="block text-ink-3">{j.requestedBy ?? "unknown"}</span></td>
                    <td className={`${tdCls} whitespace-nowrap text-xs tabular-nums text-ink-2`}>{j.startedAt ?? "—"}<span className="block">{j.finishedAt ?? "—"}</span></td>
                    <td className={`${tdCls} min-w-80`}>
                      {j.logTail ? (
                        <details>
                          <summary className="tap flex cursor-pointer items-center text-xs font-medium text-accent">Show log</summary>
                          <pre className="mt-1 max-h-80 max-w-2xl overflow-auto whitespace-pre-wrap rounded-md bg-surface-2 p-2 font-mono text-[11px] text-ink-2">{j.logTail}</pre>
                        </details>
                      ) : <span className="text-xs text-ink-3">No output yet</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <Pager prev={f.page > 1 ? filterHref("/admin/jobs", f, { page: f.page - 1 }) : null} next={f.page < pages ? filterHref("/admin/jobs", f, { page: f.page + 1 }) : null} />
      </SectionCard>
    </div>
  );
}
