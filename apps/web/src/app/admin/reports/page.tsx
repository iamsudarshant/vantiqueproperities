import { notFound } from "next/navigation";
import { PageHeader, SegmentLinks, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { KeyValueTable, Stat, StatGrid } from "@/components/admin/Stat";
import { cardCls } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { crmReports } from "@/lib/crm/metrics";
import { ACTIVE_STAGES, STAGES, STAGE_LABEL, isStage, sourceLabel } from "@/lib/crm/pipeline";
import { canManageCrm } from "@/lib/crm/scope";

export const dynamic = "force-dynamic";

const RANGES = [30, 90, 365] as const;
const pct = (n: number, d: number) => (d > 0 ? `${Math.round((n / d) * 100)}%` : "—");

/** Reports & analytics (editors and admins): pipeline, sources, agents, monthly trend, lost reasons. */
export default async function ReportsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  if (!canManageCrm(me)) notFound();
  const sp = await searchParams;
  const raw = Number(Array.isArray(sp.days) ? sp.days[0] : sp.days);
  const days = (RANGES as readonly number[]).includes(raw) ? raw : 90;
  const r = await crmReports(me, days);
  const stageCount = new Map(r.byStage.map((s) => [s.stage, s.n]));
  const total = r.byStage.reduce((a, s) => a + s.n, 0);
  const won = stageCount.get("won") ?? 0;
  const lost = stageCount.get("lost") ?? 0;
  const open = total - won - lost;
  const maxMonth = Math.max(1, ...r.monthly.map((m) => m.created));
  const avg = new Map(r.avgDaysInStage.map((a) => [a.stage, a.days]));

  return (
    <div className="space-y-6">
      <PageHeader title="Reports & analytics" description="Live figures from the CRM. Source and agent tables cover leads received in the selected period; the pipeline covers all current leads." />
      <SegmentLinks label="Period" items={RANGES.map((d) => ({ href: `/admin/reports?days=${d}`, label: d === 365 ? "12 months" : `${d} days`, active: d === days }))} />

      <StatGrid cols={4}>
        <Stat label="All leads" value={total} />
        <Stat label="Open" value={open} />
        <Stat label="Won" value={won} tone="verified" hint={`Win rate ${pct(won, won + lost)} of decided leads`} />
        <Stat label="Lost" value={lost} />
      </StatGrid>

      <div className="grid gap-4 lg:grid-cols-2">
        <KeyValueTable caption="Pipeline by stage (all current leads)" rows={STAGES.map((s) => [STAGE_LABEL[s], stageCount.get(s) ?? 0])} />
        <KeyValueTable
          caption="Average days in current stage (open leads)"
          rows={ACTIVE_STAGES.map((s) => [STAGE_LABEL[s], avg.get(s) == null ? "—" : `${avg.get(s)} d`])}
        />
      </div>

      <section className="space-y-2" aria-labelledby="rep-source">
        <h2 id="rep-source" className="font-display text-lg font-semibold text-ink">Lead sources</h2>
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <thead><tr><th scope="col" className={thCls}>Source</th><th scope="col" className={thCls}>Leads</th><th scope="col" className={thCls}>Won</th><th scope="col" className={thCls}>Lost</th><th scope="col" className={thCls}>Conversion</th></tr></thead>
            <tbody className={tbodyCls}>
              {r.bySource.map((s) => (
                <tr key={s.source}><td className={tdCls}>{sourceLabel(s.source)}</td><td className={tdCls}>{s.n}</td><td className={tdCls}>{s.won}</td><td className={tdCls}>{s.lost}</td><td className={tdCls}>{pct(s.won, s.n)}</td></tr>
              ))}
              {r.bySource.length === 0 && <tr><td className={`${tdCls} text-ink-3`} colSpan={5}>No leads in this period.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-2" aria-labelledby="rep-agent">
        <h2 id="rep-agent" className="font-display text-lg font-semibold text-ink">Sales agents</h2>
        <div className={tableWrapCls}>
          <table className={tableCls}>
            <thead><tr><th scope="col" className={thCls}>Agent</th><th scope="col" className={thCls}>Leads</th><th scope="col" className={thCls}>Open</th><th scope="col" className={thCls}>Won</th><th scope="col" className={thCls}>Lost</th><th scope="col" className={thCls}>Conversion</th><th scope="col" className={thCls}>Overdue follow-ups</th></tr></thead>
            <tbody className={tbodyCls}>
              {r.byAgent.map((a) => (
                <tr key={a.id ?? "none"}>
                  <td className={tdCls}>{a.label ?? <span className="text-indicative">Unassigned</span>}</td>
                  <td className={tdCls}>{a.total}</td><td className={tdCls}>{a.open}</td><td className={tdCls}>{a.won}</td><td className={tdCls}>{a.lost}</td>
                  <td className={tdCls}>{pct(a.won, a.total)}</td><td className={`${tdCls} ${a.overdue ? "font-semibold text-danger" : ""}`}>{a.id == null ? "—" : a.overdue}</td>
                </tr>
              ))}
              {r.byAgent.length === 0 && <tr><td className={`${tdCls} text-ink-3`} colSpan={7}>No leads in this period.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section className={`${cardCls} p-4`} aria-labelledby="rep-month">
          <h2 id="rep-month" className="font-display text-lg font-semibold text-ink">New leads and wins by month</h2>
          {r.monthly.length === 0 ? <p className="mt-2 text-sm text-ink-3">No data yet.</p> : (
            <table className="mt-3 w-full text-sm tabular-nums">
              <caption className="sr-only">New leads and wins per month (last 12 months)</caption>
              <thead><tr className="text-left text-xs uppercase tracking-wide text-ink-2"><th className="py-1 pr-3">Month</th><th className="py-1 pr-3">New leads</th><th className="py-1">Won</th></tr></thead>
              <tbody className="divide-y divide-line">
                {r.monthly.map((m) => (
                  <tr key={m.month}>
                    <td className="py-1.5 pr-3 whitespace-nowrap text-ink-2">{m.month}</td>
                    <td className="py-1.5 pr-3">
                      <div className="flex items-center gap-2">
                        <span aria-hidden className="h-2 rounded-full bg-accent" style={{ width: `${Math.max(2, Math.round((m.created / maxMonth) * 120))}px` }} />
                        {m.created}
                      </div>
                    </td>
                    <td className="py-1.5">{m.won}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
        <KeyValueTable caption={`Lost reasons (last ${days} days)`} rows={r.lostReasons.map((l) => [l.reason, l.n])} />
      </div>
      <p className="text-xs text-ink-3">Stages: {STAGES.filter(isStage).map((s) => STAGE_LABEL[s]).join(" → ")}.</p>
    </div>
  );
}
