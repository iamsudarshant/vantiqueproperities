import type { ComponentType } from "react";
import { Badge, PageHeader, Pager, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls, type BadgeTone } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { CheckCircle, Heartbeat, Warning, XCircle, type IconProps } from "@/components/icons";
import { EmptyState } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { JobPanel } from "@/components/admin/JobPanel";
import { TableFilters } from "@/components/admin/TableFilters";
import { filterHref, filterParams, parseFilters, Where } from "@/lib/admin-filters";
import { query } from "@/lib/db";
import { readRetryGeoState, type Check } from "@/lib/monitor/checks";
import type { Status } from "@/lib/monitor/evaluate";
import { latestRun, recentRuns } from "@/lib/monitor/read";
import { runChecksNow } from "./actions";
import { RunChecksForm } from "./RunChecksForm";
import { TrendChart } from "./TrendChart";

export const dynamic = "force-dynamic";
export const metadata = { title: "System health" };

const STATUS: Record<Status, { icon: ComponentType<IconProps>; label: string; tone: BadgeTone; cls: string }> = {
  ok: { icon: CheckCircle, label: "OK", tone: "verified", cls: "text-verified" },
  warn: { icon: Warning, label: "Warning", tone: "indicative", cls: "text-indicative" },
  fail: { icon: XCircle, label: "Failing", tone: "danger", cls: "text-danger" },
};

/** Icon + text, so the state never depends on colour alone. */
function StatusLabel({ status }: { status: Status }) {
  const s = STATUS[status];
  const Icon = s.icon;
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold ${s.cls}`}>
      <Icon size={18} weight="fill" aria-hidden />
      {s.label}
    </span>
  );
}

const ORDER: Record<Status, number> = { fail: 0, warn: 1, ok: 2 };

const RUNS_PER_PAGE = 25;
const STATUSES = ["ok", "warn", "fail"] as const;
const RUN_SORTS: Record<string, string> = { started: "started_at", duration: "duration_ms", fails: "fail_count", pins: "pins_count" };
type HistoryRow = { id: number; started_at: string; duration_ms: number; trigger_source: string; overall: Status; ok_count: number; warn_count: number; fail_count: number; pins_count: number | null };

export default async function HealthPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("admin");
  const sp = await searchParams;
  let latest: Awaited<ReturnType<typeof latestRun>> = null;
  let runs: Awaited<ReturnType<typeof recentRuns>> = [];
  let loadError = false;
  try {
    [latest, runs] = await Promise.all([latestRun(), recentRuns(96)]);
  } catch {
    loadError = true;
  }
  const retry = readRetryGeoState();
  const r = latest?.report;
  const allGroups = r ? [...new Set(r.checks.map((c) => c.group))] : [];

  // Latest-run checks: filtered in memory (they come from the stored report JSON, not a table).
  const cf = parseFilters(sp, { q: true, selects: { status: STATUSES, group: allGroups } });
  const ql = cf.q.toLowerCase();
  const checkMatches = (c: Check) =>
    (!cf.sel.status || c.status === cf.sel.status) &&
    (!cf.sel.group || c.group === cf.sel.group) &&
    (!ql || `${c.label} ${c.value} ${c.detail ?? ""} ${c.id}`.toLowerCase().includes(ql));
  const groups = allGroups.filter((g) => r!.checks.some((c) => c.group === g && checkMatches(c)));
  const checkTotal = r ? r.checks.filter(checkMatches).length : 0;

  // Run history: SQL filters on monitor_runs.
  let triggers: string[] = [];
  let history: HistoryRow[] = [];
  let historyTotal = 0;
  const rf0 = { selects: { overall: STATUSES, trigger: [] as string[] }, dates: true, sorts: Object.keys(RUN_SORTS) };
  let rf = parseFilters(sp, rf0);
  if (!loadError) {
    try {
      triggers = (await query<{ t: string }>("SELECT DISTINCT trigger_source t FROM monitor_runs ORDER BY t")).map((x) => x.t);
      rf = parseFilters(sp, { ...rf0, selects: { overall: STATUSES, trigger: triggers } });
      const w = new Where();
      w.addIf(rf.sel.overall, "overall = ?", rf.sel.overall);
      w.addIf(rf.sel.trigger, "trigger_source = ?", rf.sel.trigger);
      w.dateRange("started_at", rf.from, rf.to);
      const [[{ n }], rows] = await Promise.all([
        query<{ n: number }>(`SELECT COUNT(*) n FROM monitor_runs WHERE ${w.sql}`, w.params),
        query<HistoryRow>(
          `SELECT id, started_at, duration_ms, trigger_source, overall, ok_count, warn_count, fail_count, pins_count FROM monitor_runs
            WHERE ${w.sql} ORDER BY ${RUN_SORTS[rf.sort ?? "started"]} ${rf.dir === "asc" ? "ASC" : "DESC"}, id DESC LIMIT ? OFFSET ?`,
          [...w.params, RUNS_PER_PAGE, (rf.page - 1) * RUNS_PER_PAGE],
        ),
      ]);
      historyTotal = Number(n);
      history = rows;
    } catch {
      /* table missing: shown by loadError above */
    }
  }
  const checkParams = filterParams(cf);
  const runParams = filterParams(rf);
  const historyPages = Math.ceil(historyTotal / RUNS_PER_PAGE);

  return (
    <div className="space-y-6">
      <PageHeader
        title="System health"
        description="Database, app pages, map services, Overpass mirrors, data freshness, backups, disk and logs. Scheduled every 15 minutes by scripts/monitor-health.ts (see docs/MONITORING.md)."
        actions={<RunChecksForm action={runChecksNow} />}
      />

      {loadError && (
        <EmptyState icon={Heartbeat} title="Monitoring table missing">Run <code>npm run db:migrate</code> (migration 019), then run the checks.</EmptyState>
      )}
      {!loadError && !r && (
        <EmptyState icon={Heartbeat} title="No health runs yet">Press “Run checks now”, or run <code>npm run monitor:health</code>.</EmptyState>
      )}

      {r && latest && (
        <>
          <section aria-labelledby="overall" className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-lg border border-line bg-surface p-4">
            <h2 id="overall" className="sr-only">Latest run</h2>
            <div className="flex items-center gap-2 text-lg"><span className="text-ink-2">Overall</span> <StatusLabel status={r.overall} /></div>
            <p className="text-sm text-ink-2">
              Run #{latest.row.id} at <span className="tabular-nums">{latest.row.started_at}</span> UTC ({r.trigger}, {(r.durationMs / 1000).toFixed(1)} s) against {r.baseUrl}
            </p>
            <ul className="flex flex-wrap gap-1.5" aria-label="Check counts">
              <li><Badge tone="verified">{r.counts.ok} OK</Badge></li>
              <li><Badge tone="indicative">{r.counts.warn} warning</Badge></li>
              <li><Badge tone="danger">{r.counts.fail} failing</Badge></li>
            </ul>
          </section>

          <StatGrid cols={4}>
            <Stat label="Pins on map" value={r.metrics.pinsCount ?? "?"} icon={Heartbeat} />
            <Stat label="Mean quality" value={r.metrics.qualityMean ?? "?"} hint={r.metrics.qualityScored ? `${r.metrics.qualityScored.toLocaleString("en-IN")} scored` : undefined} />
            <Stat label="Candidates pending" value={r.metrics.candidatesPending ?? "?"} />
            <Stat
              label="Overpass mirror"
              value={r.metrics.overpassUp.length ? "Up" : "Down"}
              hint={r.metrics.overpassUp.length ? r.metrics.overpassUp.join(", ") : "Geo jobs paused"}
              tone={r.metrics.overpassUp.length ? "verified" : "danger"}
              icon={r.metrics.overpassUp.length ? CheckCircle : XCircle}
            />
          </StatGrid>

          <TableFilters
            label="Filter checks"
            values={checkParams}
            keep={runParams}
            resultLabel={`${checkTotal.toLocaleString("en-IN")} of ${r.checks.length.toLocaleString("en-IN")} checks`}
            fields={[
              { kind: "search", label: "Search checks", placeholder: "Check name, value or detail" },
              { kind: "select", name: "status", label: "Status", options: STATUSES.map((x) => ({ value: x, label: STATUS[x].label })), allLabel: "All statuses" },
              { kind: "select", name: "group", label: "Group", options: allGroups.map((g) => ({ value: g, label: g })), allLabel: "All groups" },
            ]}
          />
          {groups.length === 0 && <EmptyState icon={Heartbeat} title="No checks match these filters">Reset the filters to see every check.</EmptyState>}

          {groups.map((g) => {
            const checks = r.checks.filter((c: Check) => c.group === g && checkMatches(c)).sort((a, b) => ORDER[a.status] - ORDER[b.status]);
            return (
              <SectionCard key={g} title={g}>
                <div className={tableWrapCls}>
                  <table className={tableCls}>
                    <caption className="sr-only">{g} checks</caption>
                    <thead>
                      <tr>
                        <th scope="col" className={thCls}>Status</th>
                        <th scope="col" className={thCls}>Check</th>
                        <th scope="col" className={thCls}>Value</th>
                        <th scope="col" className={thCls}>Detail</th>
                      </tr>
                    </thead>
                    <tbody className={tbodyCls}>
                      {checks.map((c) => (
                        <tr key={c.id}>
                          <td className={tdCls}><StatusLabel status={c.status} /></td>
                          <th scope="row" className={`${tdCls} text-left font-medium text-ink`}>{c.label}</th>
                          <td className={`${tdCls} tabular-nums text-ink`}>{c.value}</td>
                          <td className={`${tdCls} wrap-anywhere min-w-64 text-ink-2`}>{c.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SectionCard>
            );
          })}
        </>
      )}

      {runs.length > 0 && (
        <SectionCard title="Trends" description={`Last ${runs.length} runs. Pins should only grow; a drop is flagged by the pins check.`}>
          <div className="grid gap-6 lg:grid-cols-2">
            <TrendChart title="Pins on the map" points={runs.map((x) => ({ at: x.started_at, value: x.pins_count }))} format={(v) => Math.round(v).toLocaleString("en-IN")} />
            <TrendChart title="Mean quality score" points={runs.map((x) => ({ at: x.started_at, value: x.quality_mean }))} format={(v) => v.toFixed(1)} />
          </div>
        </SectionCard>
      )}

      {!loadError && (
        <SectionCard title="Run history" description="Every stored health run (scheduled, CLI, admin and job runs).">
          <TableFilters
            label="Filter run history"
            values={runParams}
            keep={checkParams}
            resultLabel={`${historyTotal.toLocaleString("en-IN")} run(s)`}
            fields={[
              { kind: "select", name: "overall", label: "Overall", options: STATUSES.map((x) => ({ value: x, label: STATUS[x].label })), allLabel: "Any result" },
              { kind: "select", name: "trigger", label: "Trigger", options: triggers.map((t) => ({ value: t, label: t })), allLabel: "Any trigger" },
              { kind: "dates", label: "Started (UTC)" },
              { kind: "sort", options: [{ value: "started", label: "Started" }, { value: "duration", label: "Duration" }, { value: "fails", label: "Failures" }, { value: "pins", label: "Pins" }] },
            ]}
          />
          {history.length === 0 ? (
            <p className="text-sm text-ink-3">No runs match these filters.</p>
          ) : (
            <div className={tableWrapCls}>
              <table className={tableCls}>
                <caption className="sr-only">Health run history</caption>
                <thead>
                  <tr>
                    <th scope="col" className={thCls}>Started (UTC)</th>
                    <th scope="col" className={thCls}>Overall</th>
                    <th scope="col" className={thCls}>Trigger</th>
                    <th scope="col" className={`${thCls} text-right`}>OK / warn / fail</th>
                    <th scope="col" className={`${thCls} text-right`}>Pins</th>
                    <th scope="col" className={`${thCls} text-right`}>Duration</th>
                  </tr>
                </thead>
                <tbody className={tbodyCls}>
                  {history.map((h) => (
                    <tr key={h.id}>
                      <td className={`${tdCls} whitespace-nowrap tabular-nums`}>{h.started_at}</td>
                      <td className={tdCls}><StatusLabel status={h.overall} /></td>
                      <td className={`${tdCls} text-ink-2`}>{h.trigger_source}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{h.ok_count} / {h.warn_count} / {h.fail_count}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{h.pins_count == null ? "–" : Number(h.pins_count).toLocaleString("en-IN")}</td>
                      <td className={`${tdCls} text-right tabular-nums`}>{(Number(h.duration_ms) / 1000).toFixed(1)} s</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager
            prev={rf.page > 1 ? filterHref("/admin/health", rf, { page: rf.page - 1 }, checkParams) : null}
            next={rf.page < historyPages ? filterHref("/admin/health", rf, { page: rf.page + 1 }, checkParams) : null}
          />
        </SectionCard>
      )}

      <JobPanel kinds={["monitor.health"]} user={user} title="Background health run" description="Runs npm run monitor:health as a background job (logs on the Jobs page). “Run checks now” above runs a quicker in-request check." />

      <SectionCard title="Geo job retry" description="scripts/monitor-retry-geo.ts runs geo:highways and geo:osm-locate when an Overpass mirror answers (hourly).">
        {retry?.lastRunAt ? (
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="font-semibold text-ink">Last attempt (UTC)</dt><dd className="tabular-nums text-ink-2">{retry.lastRunAt}</dd></div>
            <div><dt className="font-semibold text-ink">Result</dt><dd className="text-ink-2">{retry.lastResult ?? "?"}{retry.mirror ? ` (mirror ${retry.mirror})` : ""}</dd></div>
            {Object.entries(retry.jobs ?? {}).map(([job, j]) => (
              <div key={job}>
                <dt className="font-semibold text-ink">{job}</dt>
                <dd className="text-ink-2">
                  {j.completedAt ? `Complete (${j.completedAt})` : j.lastExit === 2 ? "Incomplete, resumes next run" : `Last exit ${j.lastExit ?? "?"}`}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-ink-2">Not run yet.</p>
        )}
      </SectionCard>
    </div>
  );
}
