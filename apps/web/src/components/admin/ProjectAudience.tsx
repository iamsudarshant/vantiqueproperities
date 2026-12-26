import Link from "next/link";
import { Badge, tableCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { Stat, StatGrid } from "@/components/admin/Stat";
import { ActionForm } from "@/components/crm/ActionForm";
import { StageBadge } from "@/components/crm/Badges";
import { CalendarCheck, NotePencil, Plus } from "@/components/icons";
import { inputCls, labelCls } from "@/components/ui";
import { projectViewStats, type ProjectViewStats } from "@/lib/analytics/project-views";
import { assignableStaff } from "@/lib/crm/leads";
import { FOLLOW_UP_TYPES, formatDay, formatIst, optionLabel } from "@/lib/crm/options";
import { ACTIVE_STAGES, allowedTargets, LEAD_SOURCES, sourceLabel, STAGE_LABEL, STAGES } from "@/lib/crm/pipeline";
import { projectAudience } from "@/lib/crm/project-audience";
import { canManageCrm, type CrmActor } from "@/lib/crm/scope";
import { addFollowUpAction, moveStageFormAction, updateLeadMetaAction } from "@/app/admin/leads/actions";
import { addProjectLeadAction } from "@/app/admin/projects/audience-actions";

/**
 * "Visitors & leads" section of /admin/projects/[id] (owner request 2026-11-24): page views of the public project
 * page, customers' interest (shortlists, linked buyers), enquiries by stage and source, site visits, outcomes, the
 * recent leads with inline updates, and an "Add lead" form. Server component; every write goes through the CRM's
 * own server actions (stage rules, scoping and audit unchanged). Agents see lead figures for their own leads only.
 */

const field = `${inputCls} mt-1`;
const fmt = (n: number) => n.toLocaleString("en-IN");
const shortDay = (day: string) => formatDay(day).replace(/ \d{4}$/, "");

function Bars({ points, label, caption }: { points: { key: string; label: string; views: number; unique: number }[]; label: string; caption: string }) {
  const max = Math.max(1, ...points.map((p) => p.views));
  const total = points.reduce((a, p) => a + p.views, 0);
  return (
    <figure className="min-w-0 space-y-2" data-trend={label}>
      <figcaption className="text-sm font-medium text-ink">{caption} <span className="font-normal text-ink-3">({fmt(total)} views)</span></figcaption>
      <div aria-hidden className="flex h-24 items-end gap-px rounded-md border border-line bg-surface-2 px-1 pt-2">
        {points.map((p) => (
          <div key={p.key} className="flex h-full min-w-0 flex-1 flex-col justify-end" title={`${p.label}: ${p.views} views, ${p.unique} unique`}>
            <div className="rounded-t-sm bg-accent/80" style={{ height: `${p.views ? Math.max(4, (p.views / max) * 100) : 0}%` }} />
          </div>
        ))}
      </div>
      <div aria-hidden className="flex justify-between text-[11px] text-ink-3">
        <span>{points[0]?.label}</span>
        <span>{points[points.length - 1]?.label}</span>
      </div>
      {/* sr-only on a wrapper, not the table: a table never shrinks below its content, so an sr-only TABLE still
          widened the page on phones. */}
      <div className="sr-only">
      <table>
          <caption>{caption}</caption>
          <thead><tr><th scope="col">Period</th><th scope="col">Views</th><th scope="col">Unique visitors</th></tr></thead>
          <tbody>{points.map((p) => <tr key={p.key}><th scope="row">{p.label}</th><td>{p.views}</td><td>{p.unique}</td></tr>)}</tbody>
        </table>
      </div>
    </figure>
  );
}

function Counts({ title, rows, empty }: { title: string; rows: [string, number][]; empty: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-surface p-4 shadow-xs">
      <h3 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">{title}</h3>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-ink-3">{empty}</p>
      ) : (
        <dl className="mt-2 space-y-1 text-sm">
          {rows.map(([k, v]) => (
            <div key={k} className="flex items-baseline justify-between gap-3">
              <dt className="min-w-0 text-ink-2">{k}</dt>
              <dd className="tabular-nums font-medium text-ink">{fmt(v)}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function ViewsBlock({ v }: { v: ProjectViewStats }) {
  return (
    <div className="space-y-4" data-audience-views>
      <p className="rounded-md bg-surface-2 p-3 text-sm text-ink-2">
        Page views are counted from when this feature was deployed
        {v.allTime.since ? <> (first recorded day: <span className="tabular-nums">{formatDay(v.allTime.since)}</span>)</> : <> (nothing recorded yet)</>}.
        Only real visitors of the public project page count: search crawlers, link previews, automated tools, prefetches and
        signed-in staff are left out. A unique visitor is one browser or signed-in customer per day, so the 7/30/90-day
        figures add up daily uniques. Days are India time.
      </p>
      <StatGrid cols={6}>
        <Stat label="Views, 7 days" value={v.totals[7].views} hint={`${fmt(v.totals[7].unique)} unique`} />
        <Stat label="Views, 30 days" value={v.totals[30].views} hint={`${fmt(v.totals[30].unique)} unique`} />
        <Stat label="Views, 90 days" value={v.totals[90].views} hint={`${fmt(v.totals[90].unique)} unique`} />
        <Stat label="Unique, 7 days" value={v.totals[7].unique} hint={`${fmt(v.totals[7].signedIn)} signed in`} />
        <Stat label="Unique, 30 days" value={v.totals[30].unique} hint={`${fmt(v.totals[30].signedIn)} signed in`} />
        <Stat label="Unique, 90 days" value={v.totals[90].unique} hint={`${fmt(v.totals[90].signedIn)} signed in`} />
      </StatGrid>
      <div className="grid gap-4 md:grid-cols-2">
        <Bars label="daily" caption="Daily views, last 30 days" points={v.daily.map((p) => ({ key: p.day, label: shortDay(p.day), views: p.views, unique: p.unique }))} />
        <Bars label="weekly" caption="Weekly views, last 13 weeks" points={v.weekly.map((p) => ({ key: p.day, label: `${shortDay(p.from)} – ${shortDay(p.day)}`, views: p.views, unique: p.unique }))} />
      </div>
    </div>
  );
}

export async function ProjectAudience({ actor, projectId }: { actor: CrmActor; projectId: number }) {
  const manage = canManageCrm(actor);
  const [views, a, staff] = await Promise.all([
    projectViewStats(projectId),
    projectAudience(actor, projectId),
    manage ? assignableStaff() : Promise.resolve([]),
  ]);
  const staffLabel = (s: { label: string; role: string }) => `${s.label}${s.role === "admin" ? " (admin)" : ""}`;
  const leadsHref = `/admin/leads?project=${projectId}`;
  const stageRows = STAGES.filter((s) => a.leads.byStage[s] > 0).map((s) => [STAGE_LABEL[s], a.leads.byStage[s]] as [string, number]);

  return (
    <div className="space-y-6">
      <ViewsBlock v={views} />

      <div className="space-y-3" data-audience-leads>
        {!manage && <p className="text-sm text-ink-2">Lead figures below count only the leads assigned to you.</p>}
        <StatGrid cols={6}>
          <Stat label="Saved by customers" value={a.saved.total} hint={`${fmt(a.saved.last30)} in the last 30 days`} />
          <Stat label="Linked buyers" value={a.buyers.total} hint="Interested, preferred, visited or booked" />
          <Stat label="Enquiries" value={a.leads.total} hint={`${fmt(a.leads.thisMonth)} this month · ${fmt(a.leads.last30)} in 30 days`} href={leadsHref} />
          <Stat label="Site visits" value={a.visits.upcoming} hint={`upcoming · ${fmt(a.visits.completed)} done · ${fmt(a.visits.noShow)} no-show`} />
          <Stat label="Won" value={a.leads.won} tone="verified" />
          <Stat label="Lost" value={a.leads.lost} hint={a.leads.spam ? `${fmt(a.leads.spam)} marked spam` : undefined} />
        </StatGrid>
        <div className="grid gap-3 md:grid-cols-3">
          <Counts title="Enquiries by stage" rows={stageRows} empty="No enquiries yet." />
          <Counts title="Enquiries by source" rows={a.leads.bySource.map((r) => [sourceLabel(r.source), r.n])} empty="No enquiries yet." />
          <Counts
            title="Linked buyers by interest"
            rows={Object.entries(a.buyers.byRelation).map(([k, v]) => [k.charAt(0).toUpperCase() + k.slice(1), v])}
            empty="No buyers linked to this project."
          />
        </div>
      </div>

      {manage && (
        <details className="rounded-lg border border-line bg-surface p-4 shadow-xs" data-add-lead>
          <summary className="tap cursor-pointer font-medium text-accent">
            <Plus size={16} aria-hidden className="mr-1 inline" />Add lead for this project
          </summary>
          <p className="mt-2 text-sm text-ink-2">
            For walk-ins, calls and referrals of people who asked to be contacted. A buyer with the same phone number is reused, not duplicated.
          </p>
          <ActionForm action={addProjectLeadAction} hidden={{ projectId }} submitLabel="Add lead" pendingLabel="Adding…" resetOnSuccess label="Add lead for this project" className="mt-3">
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label htmlFor="pa-name" className={labelCls}>Name</label>
                <input id="pa-name" name="name" required minLength={2} maxLength={200} autoComplete="off" className={field} />
              </div>
              <div>
                <label htmlFor="pa-phone" className={labelCls}>Phone</label>
                <input id="pa-phone" name="phone" type="tel" inputMode="tel" maxLength={20} autoComplete="off" className={field} aria-describedby="pa-phone-hint" />
                <p id="pa-phone-hint" className="mt-1 text-xs text-ink-3">Phone or email is required.</p>
              </div>
              <div>
                <label htmlFor="pa-email" className={labelCls}>Email (optional)</label>
                <input id="pa-email" name="email" type="email" maxLength={254} autoComplete="off" className={field} />
              </div>
              <div>
                <label htmlFor="pa-source" className={labelCls}>Source</label>
                <select id="pa-source" name="source" defaultValue="walk_in" className={field}>
                  {LEAD_SOURCES.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="pa-stage" className={labelCls}>Starting stage</label>
                <select id="pa-stage" name="stage" defaultValue="new_lead" className={field}>
                  {ACTIVE_STAGES.map((s) => <option key={s} value={s}>{STAGE_LABEL[s]}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="pa-assignee" className={labelCls}>Assigned agent (optional)</label>
                <select id="pa-assignee" name="assignedTo" defaultValue="" className={field}>
                  <option value="">Unassigned</option>
                  {staff.map((s) => <option key={s.id} value={s.id}>{staffLabel(s)}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="pa-note" className={labelCls}>Note</label>
              <textarea id="pa-note" name="note" rows={2} maxLength={1000} className={field} placeholder="What the buyer is looking for" />
            </div>
          </ActionForm>
        </details>
      )}

      <div className="space-y-2" data-recent-leads>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="text-base font-semibold text-ink">
            Recent leads <span className="font-normal text-ink-3">({a.recent.length < a.recentTotal ? `${a.recent.length} of ${fmt(a.recentTotal)}` : fmt(a.recentTotal)})</span>
          </h3>
          {a.recentTotal > 0 && <Link href={leadsHref} className="text-sm font-medium text-accent underline">All leads for this project</Link>}
        </div>
        {a.recent.length === 0 ? (
          <p className="text-sm text-ink-2">{manage ? "No leads for this project yet." : "No leads for this project are assigned to you."}</p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-line">
            <table className={tableCls}>
              <caption className="sr-only">Recent leads for this project</caption>
              <thead>
                <tr>
                  <th scope="col" className={thCls}>Name</th>
                  <th scope="col" className={thCls}>Phone</th>
                  <th scope="col" className={thCls}>Stage</th>
                  <th scope="col" className={thCls}>Assigned to</th>
                  <th scope="col" className={thCls}>Received</th>
                  <th scope="col" className={thCls}>Next follow-up</th>
                </tr>
              </thead>
              <tbody className={tbodyCls}>
                {a.recent.flatMap((l) => {
                  const targets = allowedTargets(l.stage, actor.role);
                  const hidden = { id: l.id };
                  return [
                    <tr key={l.id} data-lead-row={l.id}>
                      <td className={`${tdCls} min-w-40`}>
                        <Link href={`/admin/leads/${l.id}`} className="font-medium text-accent underline">{l.name}</Link>
                        <span className="block text-xs text-ink-3">#{l.id} · {sourceLabel(l.lead_source)}</span>
                      </td>
                      <td className={`${tdCls} whitespace-nowrap`}>{l.phone ? <a href={`tel:${l.phone}`} className="text-ink hover:underline">{l.phone}</a> : <span className="text-ink-3">–</span>}</td>
                      <td className={tdCls}><StageBadge stage={l.stage} spam={l.status === "spam"} /></td>
                      <td className={`${tdCls} text-ink-2`}>{l.assignee ?? <span className="text-indicative">Unassigned</span>}</td>
                      <td className={`${tdCls} whitespace-nowrap text-xs text-ink-2`}>{formatIst(l.created_at)}</td>
                      <td className={`${tdCls} whitespace-nowrap text-xs text-ink-2`}>{formatIst(l.next_follow_up_at)}</td>
                    </tr>,
                    <tr key={`${l.id}-u`}>
                      <td colSpan={6} className={`${tdCls} bg-surface-2/40 py-1`}>
                        <details data-lead-update={l.id}>
                          <summary className="tap cursor-pointer text-sm font-medium text-accent">Update {l.name}</summary>
                          <div className="grid gap-3 py-3 lg:grid-cols-3">
                            {targets.length > 0 ? (
                              <ActionForm action={moveStageFormAction} hidden={{ id: l.id, from: l.stage }} submitLabel="Move" pendingLabel="Moving…" label={`Move lead ${l.id}`} className="rounded-md border border-line bg-surface p-3">
                                <div>
                                  <label htmlFor={`pa-${l.id}-to`} className={labelCls}>Move to</label>
                                  <select id={`pa-${l.id}-to`} name="to" defaultValue="" required className={field}>
                                    <option value="" disabled>Choose a stage…</option>
                                    {targets.map((t) => <option key={t} value={t}>{STAGE_LABEL[t]}</option>)}
                                  </select>
                                </div>
                                <div>
                                  <label htmlFor={`pa-${l.id}-reason`} className={labelCls}>Reason (optional)</label>
                                  <input id={`pa-${l.id}-reason`} name="reason" maxLength={300} className={field} />
                                </div>
                              </ActionForm>
                            ) : (
                              <p className="rounded-md border border-line bg-surface p-3 text-sm text-ink-3">
                                {l.stage === "won" || l.stage === "lost" ? "Only an administrator can reopen this lead." : "No stage moves available."}
                              </p>
                            )}
                            <ActionForm action={updateLeadMetaAction} hidden={hidden} submitLabel="Save" pendingLabel="Saving…" resetOnSuccess label={`Assign or add a note to lead ${l.id}`} icon={<NotePencil size={16} aria-hidden />} className="rounded-md border border-line bg-surface p-3">
                              {manage && (
                                <div>
                                  <label htmlFor={`pa-${l.id}-assignee`} className={labelCls}>Assigned agent</label>
                                  <select id={`pa-${l.id}-assignee`} name="assignedTo" defaultValue={l.assigned_to ?? ""} className={field}>
                                    <option value="">Unassigned</option>
                                    {l.assigned_to != null && !staff.some((s) => s.id === l.assigned_to) && (
                                      <option value={l.assigned_to}>{l.assignee ?? `User ${l.assigned_to}`} (not assignable)</option>
                                    )}
                                    {staff.map((s) => <option key={s.id} value={s.id}>{staffLabel(s)}</option>)}
                                  </select>
                                </div>
                              )}
                              <div>
                                <label htmlFor={`pa-${l.id}-note`} className={labelCls}>Note</label>
                                <textarea id={`pa-${l.id}-note`} name="note" rows={2} maxLength={2000} className={field} />
                              </div>
                            </ActionForm>
                            <ActionForm action={addFollowUpAction} hidden={hidden} submitLabel="Schedule" pendingLabel="Scheduling…" resetOnSuccess label={`Schedule a follow-up for lead ${l.id}`} icon={<CalendarCheck size={16} aria-hidden />} className="rounded-md border border-line bg-surface p-3">
                              <div>
                                <label htmlFor={`pa-${l.id}-due`} className={labelCls}>Next follow-up (IST)</label>
                                <input id={`pa-${l.id}-due`} name="dueAt" type="datetime-local" required className={field} />
                              </div>
                              <div>
                                <label htmlFor={`pa-${l.id}-type`} className={labelCls}>Type</label>
                                <select id={`pa-${l.id}-type`} name="type" defaultValue="call" className={field}>
                                  {FOLLOW_UP_TYPES.map((t) => <option key={t} value={t}>{optionLabel(t)}</option>)}
                                </select>
                              </div>
                            </ActionForm>
                          </div>
                        </details>
                      </td>
                    </tr>,
                  ];
                })}
              </tbody>
            </table>
          </div>
        )}
        {a.visits.scheduled > a.visits.upcoming && (
          <p className="text-xs text-ink-3"><Badge tone="indicative">{fmt(a.visits.scheduled - a.visits.upcoming)}</Badge> scheduled visit(s) are past their time and still need an outcome on the lead page.</p>
        )}
      </div>
    </div>
  );
}
