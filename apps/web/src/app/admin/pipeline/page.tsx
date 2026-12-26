import { JobPanel } from "@/components/admin/JobPanel";
import { TableFilters } from "@/components/admin/TableFilters";
import { Badge, PageHeader, Pager, SectionCard, tableCls, tableWrapCls, tbodyCls, tdCls, thCls, type BadgeTone } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { CheckCircle, DownloadSimple, FlowArrow, StopCircle, Tray, WarningCircle } from "@/components/icons";
import { btn, EmptyState } from "@/components/ui";
import { filterHref, filterParams, parseFilters } from "@/lib/admin-filters";
import { hasRole } from "@/lib/auth";
import { requireRole } from "@/lib/authz";
import { BATCH_STATUSES, SOURCE_ACCESS, filterSourceCodes, listBatches, loadDashboard, type BatchSummary, type PhaseCard } from "@/lib/pipeline/dashboard";
import { PHASE_NUMBERS } from "@/lib/pipeline/phases";
import { formatDuration } from "@/lib/pipeline/stats";
import { AcknowledgeStopForm, PlanPhaseForm, RequeueFailedForm, RunBatchForm, WriteReportsForm } from "./PipelineForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Pipeline" };

const ACCESS: Record<string, { tone: BadgeTone; label: string; title: string }> = {
  automated: { tone: "verified", label: "Automated", title: "Runs when an adapter is registered" },
  manual_only: { tone: "indicative", label: "Manual only", title: "Never fetched; tasks go to the manual queue" },
  licensed_only: { tone: "info", label: "Licensed only", title: "Runs only when the licensed credential is configured" },
  blocked_captcha: { tone: "danger", label: "Blocked: CAPTCHA", title: "CAPTCHA-gated; manual or licensed handling only" },
  blocked_auth: { tone: "danger", label: "Blocked: login", title: "Login-gated; manual or licensed handling only" },
  policy_excluded: { tone: "neutral", label: "Excluded by policy", title: "Terms of use prohibit automated extraction" },
};

const JOB: Record<string, { tone: BadgeTone; label: string }> = {
  queued: { tone: "info", label: "Queued" },
  running: { tone: "accent", label: "Running" },
  done: { tone: "verified", label: "Done" },
  partial: { tone: "indicative", label: "Partial" },
  not_found: { tone: "neutral", label: "Not found" },
  failed: { tone: "danger", label: "Failed" },
  blocked_captcha: { tone: "danger", label: "Blocked: CAPTCHA" },
  blocked_auth: { tone: "danger", label: "Blocked: login" },
  manual_queue: { tone: "indicative", label: "Manual queue" },
  skipped_policy: { tone: "neutral", label: "Skipped (policy)" },
};
const STATUS_ORDER = ["queued", "running", "done", "partial", "not_found", "failed", "blocked_captcha", "blocked_auth", "manual_queue", "skipped_policy"];

const BATCH: Record<string, { tone: BadgeTone; label: string }> = {
  planned: { tone: "neutral", label: "Planned" },
  running: { tone: "accent", label: "In progress" },
  done: { tone: "verified", label: "Done" },
  stopped: { tone: "danger", label: "Stopped" },
};

const n = (v: number) => v.toLocaleString("en-IN");

function JobBadges({ jobs }: { jobs: Record<string, number> }) {
  const keys = STATUS_ORDER.filter((k) => jobs[k]);
  if (!keys.length) return <span className="text-sm text-ink-3">No tasks</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {keys.map((k) => (
        <li key={k}><Badge tone={JOB[k]?.tone ?? "neutral"}>{JOB[k]?.label ?? k} <span className="tabular-nums">{n(jobs[k])}</span></Badge></li>
      ))}
    </ul>
  );
}

function PhaseCardView({ p, isAdmin, stopped }: { p: PhaseCard; isAdmin: boolean; stopped: boolean }) {
  const open = (p.jobs.queued ?? 0) + (p.jobs.running ?? 0);
  const failed = p.jobs.failed ?? 0;
  return (
    <article className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4" aria-labelledby={`phase-${p.phase}-title`}>
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-ink-2">Phase {p.phase}</p>
          <h3 id={`phase-${p.phase}-title`} className="text-base font-semibold text-ink">{p.name}</h3>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {p.requires.length === 0 || p.entryMet ? (
            <Badge tone="verified">Entry met</Badge>
          ) : (
            <Badge tone="indicative" title="Earlier phases must pass their exit criteria">Waiting for phase {p.requires.join(", ")}</Badge>
          )}
          {p.total > 0 && (p.exit.met ? <Badge tone="verified">Exit met</Badge> : <Badge tone="danger">Exit not met</Badge>)}
        </div>
      </header>
      <p className="text-xs text-ink-2">{p.exitSummary}</p>
      <div>
        <p className="mb-1 text-xs font-medium text-ink-2">Tasks ({n(p.total)})</p>
        <JobBadges jobs={p.jobs} />
      </div>
      <p className="text-xs text-ink-2">
        Batches: {Object.keys(p.batches).length ? Object.entries(p.batches).map(([k, v]) => `${BATCH[k]?.label ?? k} ${v}`).join(", ") : "none"} ·
        Adapters: {p.adapters.length ? p.adapters.join(", ") : "none registered"}
      </p>
      {p.total > 0 && (
        <details className="rounded-md border border-line bg-surface-2 px-3 py-2 text-sm">
          <summary className="tap cursor-pointer font-medium text-ink">Exit criteria</summary>
          <ul className="mt-2 space-y-1">
            {p.exit.criteria.map((c) => (
              <li key={c.label} className="flex items-start gap-1.5">
                {c.met ? <CheckCircle size={16} weight="fill" aria-hidden className="mt-0.5 shrink-0 text-verified" /> : <WarningCircle size={16} weight="fill" aria-hidden className="mt-0.5 shrink-0 text-danger" />}
                <span><span className="sr-only">{c.met ? "Met: " : "Not met: "}</span>{c.label}: <span className="tabular-nums">{c.value}</span> <span className="text-ink-3">(target {c.target})</span></span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {isAdmin && (
        <div className="mt-auto space-y-3 border-t border-line pt-3">
          {p.total > 0 && (
            <div className="flex flex-wrap items-start gap-2">
              <RunBatchForm phase={p.phase} disabled={open === 0 || stopped} />
              {failed > 0 && <RequeueFailedForm phase={p.phase} count={failed} />}
            </div>
          )}
          <details>
            <summary className="tap cursor-pointer text-sm font-medium text-accent">Plan phase {p.phase}…</summary>
            <div className="mt-2"><PlanPhaseForm phase={p.phase} name={p.name} /></div>
          </details>
        </div>
      )}
    </article>
  );
}

function batchLine(b: BatchSummary): string {
  const s = b.stats ?? b.progress;
  if (!s) return "Not started";
  const parts = [
    `${n(s.completed)} completed`,
    `${n(Object.values(s.failed_by_error).reduce((a, c) => a + c, 0))} failed`,
    `${n(Object.values(s.blocked_by_source).reduce((a, c) => a + c, 0))} blocked`,
    `${n(Object.values(s.manual_by_source).reduce((a, c) => a + c, 0))} manual`,
    `${n(Object.values(s.awaiting_adapter_by_source).reduce((a, c) => a + c, 0))} awaiting adapter`,
  ];
  if (s.avg_seconds_per_task != null) parts.push(`${s.avg_seconds_per_task} s/task`);
  return parts.join(" · ");
}

const BATCH_SPEC = {
  q: true, dates: true, selects: { phase: PHASE_NUMBERS.map(String), status: BATCH_STATUSES }, sorts: ["finished", "phase", "size", "id"],
} as const;
const AGENTS = ["A", "B", "C", "D", "E", "F", "G", "H", "Q"] as const;
const SOURCE_SPEC = { selects: { access: SOURCE_ACCESS, agent: AGENTS } } as const;
const BATCHES_PER_PAGE = 20;

export default async function PipelinePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireRole("editor");
  const isAdmin = hasRole(user, "admin");
  const sp = await searchParams;
  const bf = parseFilters(sp, BATCH_SPEC);
  const sf = parseFilters(sp, SOURCE_SPEC);
  const bKeep = filterParams(sf);
  const sKeep = filterParams(bf);
  const [d, batchPage, sourceCodes] = await Promise.all([loadDashboard(), listBatches(bf, BATCHES_PER_PAGE), filterSourceCodes(sf)]);
  const sources = sourceCodes ? d.sources.filter((s) => sourceCodes.has(s.code)) : d.sources;
  const batchPages = Math.ceil(batchPage.total / BATCHES_PER_PAGE);
  const totals: Record<string, number> = {};
  for (const p of d.phases) for (const [k, v] of Object.entries(p.jobs)) totals[k] = (totals[k] ?? 0) + v;
  const total = Object.values(totals).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Pipeline"
        description="MahaRERA enrichment orchestrator: phases, batches and tasks per source. Sources marked manual-only, blocked or excluded are never fetched; their tasks wait in the manual-review queue."
        actions={
          <>
            <a href="/admin/pipeline/export" className={btn({ variant: "secondary" })} download>
              <DownloadSimple size={16} aria-hidden />
              Export manual queue (CSV)
            </a>
            {isAdmin && <WriteReportsForm />}
          </>
        }
      />

      {d.stop ? (
        <section role="alert" className="space-y-3 rounded-lg border border-danger/30 bg-danger-soft p-4">
          <h2 className="flex items-center gap-2 text-base font-semibold text-danger">
            <StopCircle size={20} weight="fill" aria-hidden />
            Stop rule triggered: phase {d.stop.phase}, batch {d.stop.batchNo}
          </h2>
          <ul className="list-disc space-y-1 pl-5 text-sm text-ink">
            {d.stop.reasons.map((r) => <li key={r}>{r}</li>)}
          </ul>
          <p className="text-sm text-ink-2">No batch runs until a human decision is recorded.</p>
          {isAdmin ? <AcknowledgeStopForm /> : <p className="text-sm text-ink-2">An admin must record the decision.</p>}
        </section>
      ) : (
        <p className="flex items-center gap-1.5 text-sm text-verified">
          <CheckCircle size={16} weight="fill" aria-hidden />
          Stop rule not triggered (halts if a source fails over 20% in two consecutive batches, or its fill rate drops over 10 points).
        </p>
      )}

      <StatGrid cols={5}>
        <Stat label="Tasks" value={total} icon={FlowArrow} />
        <Stat label="Done" value={(totals.done ?? 0) + (totals.partial ?? 0)} tone="verified" hint="Done or partial" />
        <Stat label="Queued" value={totals.queued ?? 0} tone="accent" hint="Incl. tasks awaiting an adapter" />
        <Stat label="Manual queue" value={d.manualTotal} tone="indicative" icon={Tray} hint="Manual-only or blocked" />
        <Stat label="Failed" value={totals.failed ?? 0} tone="danger" />
      </StatGrid>

      <SectionCard title="Phases" description="Phases run in order; 3 and 5 may run in parallel once phase 2 has passed. Run next batch dispatches up to 25 adapter tasks or 60 seconds.">
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {d.phases.map((p) => <PhaseCardView key={p.phase} p={p} isAdmin={isAdmin} stopped={!!d.stop} />)}
        </div>
      </SectionCard>

      <SectionCard title="Manual-review queue" description="Tasks waiting for a person (manual-only or blocked sources) and open conflicts."
        aside={<a href="/admin/pipeline/export" className={btn({ variant: "secondary", size: "sm" })} download><DownloadSimple size={16} aria-hidden />CSV</a>}>
        {d.manualBySource.length === 0 && d.openConflicts === 0 ? (
          <EmptyState icon={Tray} title="Nothing waiting for review">Plan and run a phase; tasks for manual-only or blocked sources appear here.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Manual-review queue by source</caption>
              <thead><tr><th className={thCls} scope="col">Source</th><th className={thCls} scope="col">Status</th><th className={`${thCls} text-right`} scope="col">Tasks</th></tr></thead>
              <tbody className={tbodyCls}>
                {d.manualBySource.map((r) => (
                  <tr key={`${r.source}-${r.status}`}>
                    <td className={`${tdCls} font-medium`}>{r.source}</td>
                    <td className={tdCls}><Badge tone={JOB[r.status]?.tone ?? "neutral"}>{JOB[r.status]?.label ?? r.status}</Badge></td>
                    <td className={`${tdCls} text-right tabular-nums`}>{n(r.n)}</td>
                  </tr>
                ))}
                <tr>
                  <td className={`${tdCls} font-medium`}>conflict_log</td>
                  <td className={tdCls}><Badge tone="indicative">Open conflict</Badge></td>
                  <td className={`${tdCls} text-right tabular-nums`}>{n(d.openConflicts)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      <JobPanel kinds={["pipeline.run"]} user={user} title="Run a phase in the background"
        description="Runs npm run pipeline:run -- --phase N --no-wait as a background job (all open batches of that phase; adapters keep their own rate limits and the stop rule still applies). One pipeline job at a time; logs on the Jobs page." />

      <SectionCard title="Source registry" description="Access decides whether a source may run. Changes are made in source_registry by an admin with a recorded reason.">
        <TableFilters
          label="Filter sources"
          values={filterParams(sf)}
          keep={sKeep}
          resultLabel={`${sources.length} of ${d.sources.length} source(s)`}
          fields={[
            { kind: "select", name: "access", label: "Access", options: SOURCE_ACCESS.map((a) => ({ value: a, label: ACCESS[a]?.label ?? a })), allLabel: "Any access" },
            { kind: "select", name: "agent", label: "Agent", options: AGENTS.map((a) => ({ value: a, label: `Agent ${a}` })), allLabel: "All agents" },
          ]}
        />
        {sources.length === 0 ? <p className="text-sm text-ink-2">No sources match these filters.</p> : <div className={tableWrapCls}>
          <table className={tableCls}>
            <caption className="sr-only">Sources and access</caption>
            <thead>
              <tr>
                <th className={thCls} scope="col">Source</th>
                <th className={thCls} scope="col">Agent</th>
                <th className={thCls} scope="col">Access</th>
                <th className={thCls} scope="col">Adapter</th>
                <th className={thCls} scope="col">Tasks</th>
              </tr>
            </thead>
            <tbody className={tbodyCls}>
              {sources.map((s) => {
                const a = ACCESS[s.access] ?? { tone: "neutral" as const, label: s.access, title: "" };
                return (
                  <tr key={s.code}>
                    <td className={tdCls}>
                      <p className="font-medium text-ink">{s.name}</p>
                      <p className="text-xs text-ink-3"><code>{s.code}</code>{s.notes ? ` · ${s.notes.length > 140 ? `${s.notes.slice(0, 139)}…` : s.notes}` : ""}</p>
                    </td>
                    <td className={`${tdCls} font-medium`}>{s.agent}</td>
                    <td className={tdCls}><Badge tone={a.tone} title={a.title}>{a.label}</Badge></td>
                    <td className={`${tdCls} whitespace-nowrap text-sm`}>{s.adapterPhases.length ? `Phase ${s.adapterPhases.join(", ")}` : <span className="text-ink-3">None</span>}</td>
                    <td className={tdCls}><JobBadges jobs={s.jobs} /></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>}
      </SectionCard>

      <SectionCard title="Recent batches" description="Checkpointed after every batch; in-progress batches show their latest progress.">
        <TableFilters
          label="Filter batches"
          values={filterParams(bf)}
          keep={bKeep}
          resultLabel={`${batchPage.total.toLocaleString("en-IN")} batch(es)`}
          fields={[
            { kind: "search", label: "Search batches", placeholder: "Batch #, source or error code" },
            { kind: "select", name: "phase", label: "Phase", options: PHASE_NUMBERS.map((p) => ({ value: String(p), label: `Phase ${p}` })), allLabel: "All phases" },
            { kind: "select", name: "status", label: "Status", options: BATCH_STATUSES.map((s) => ({ value: s, label: BATCH[s]?.label ?? s })), allLabel: "Any status" },
            { kind: "dates", label: "Finished or started" },
            { kind: "sort", options: [{ value: "finished", label: "Finished" }, { value: "phase", label: "Phase" }, { value: "size", label: "Size" }, { value: "id", label: "Created" }] },
          ]}
        />
        {batchPage.rows.length === 0 ? (
          d.batches.length === 0
            ? <EmptyState icon={FlowArrow} title="No batches yet">Plan phase 0 (the pilot) to create the first batch.</EmptyState>
            : <EmptyState icon={FlowArrow} title="No batches match these filters">Change or reset the filters.</EmptyState>
        ) : (
          <div className={tableWrapCls}>
            <table className={tableCls}>
              <caption className="sr-only">Recent batches</caption>
              <thead>
                <tr>
                  <th className={thCls} scope="col">Batch</th>
                  <th className={thCls} scope="col">Status</th>
                  <th className={`${thCls} text-right`} scope="col">Size</th>
                  <th className={thCls} scope="col">Outcome</th>
                  <th className={thCls} scope="col">Finished (UTC)</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {batchPage.rows.map((b) => {
                  const st = BATCH[b.status] ?? { tone: "neutral" as const, label: b.status };
                  const dur = b.startedAt && b.finishedAt ? (Date.parse(`${b.finishedAt.replace(" ", "T")}Z`) - Date.parse(`${b.startedAt.replace(" ", "T")}Z`)) / 1000 : null;
                  return (
                    <tr key={b.id}>
                      <td className={`${tdCls} whitespace-nowrap font-medium`}>Phase {b.phase} · #{b.batchNo}</td>
                      <td className={tdCls}><Badge tone={st.tone}>{st.label}</Badge></td>
                      <td className={`${tdCls} text-right tabular-nums`}>{n(b.size)}</td>
                      <td className={`${tdCls} text-sm`}>
                        {batchLine(b)}
                        {b.stop && (
                          <p className="mt-1 text-xs text-danger">
                            Stop: {b.stop.reasons.join("; ")}
                            {b.stop.acknowledged_at ? ` (decision recorded: ${b.stop.decision_note ?? ""})` : ""}
                          </p>
                        )}
                      </td>
                      <td className={`${tdCls} whitespace-nowrap text-sm tabular-nums`}>{b.finishedAt ?? "Not finished"}{dur != null ? <span className="block text-xs text-ink-3">{formatDuration(dur)}</span> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <Pager
          prev={bf.page > 1 ? filterHref("/admin/pipeline", bf, { page: bf.page - 1 }, bKeep) : null}
          next={bf.page < batchPages ? filterHref("/admin/pipeline", bf, { page: bf.page + 1 }, bKeep) : null}
        />
      </SectionCard>
    </div>
  );
}