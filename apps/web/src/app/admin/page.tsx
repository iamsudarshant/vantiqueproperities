import { requireRole } from "@/lib/authz";
import Link from "next/link";
import { ImportStatusBadge, PageHeader } from "@/components/admin/Page";
import { KeyValueTable, Stat, StatGrid } from "@/components/admin/Stat";
import {
  AddressBook, Buildings, CalendarCheck, CheckCircle, CircleDashed, Eye, EyeSlash, FileCsv, Handshake, Kanban, MapPin, PersonSimpleWalk, SealCheck,
  Stack, Target, Tray, UploadSimple, UsersThree, WarningCircle, XCircle,
} from "@/components/icons";
import { btn, cardCls, EmptyState, SectionHeading } from "@/components/ui";
import { StageBadge } from "@/components/crm/Badges";
import { query } from "@/lib/db";
import { agentWorklist, crmMetrics, projectCounts, type CrmMetrics } from "@/lib/crm/metrics";
import { formatIst, optionLabel } from "@/lib/crm/options";
import type { SessionUser } from "@/lib/auth";
import { getLaunchChecklist } from "@/lib/launch";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = {
  ongoing: "Ongoing", ongoing_extended: "Ongoing (extended)", completed: "Completed", lapsed: "Lapsed",
  deregistered: "Deregistered", abeyance: "Abeyance", unknown: "Unknown",
};

/** CRM numbers, or null when the CRM tables are not there yet (migration 032 not applied): the dashboard still renders. */
async function safeMetrics(me: SessionUser): Promise<CrmMetrics | null> {
  try {
    return await crmMetrics(me);
  } catch (e) {
    console.error("[crm] dashboard metrics unavailable:", e instanceof Error ? e.message : e);
    return null;
  }
}

export default async function AdminDashboard() {
  // Staff land here after login (contract C2). Agents get their own dashboard; editors and admins the full one.
  const me = await requireRole("agent");
  if (me.role === "agent") return <AgentDashboard me={me} />;

  const [[totals], m, projects] = await Promise.all([
    query<{ regs: number; projects: number; pending: number; mapped: number; devs: number; pins: number }>(
      `SELECT (SELECT COUNT(*) FROM rera_registrations) regs,
              (SELECT COUNT(*) FROM projects) projects,
              (SELECT COUNT(*) FROM projects WHERE location_status = 'pending') pending,
              (SELECT COUNT(*) FROM projects WHERE location_status <> 'pending') mapped,
              (SELECT COUNT(*) FROM developers) devs,
              (SELECT COUNT(*) FROM pincodes) pins`,
    ),
    safeMetrics(me),
    projectCounts(),
  ]);
  // Admins: required launch items still open (staff accounts, unsent lead emails, jobs, backups, company details).
  const launchOpen = me.role === "admin" ? (await getLaunchChecklist().catch(() => [])).filter((i) => !i.done && i.critical) : [];
  const byStatus = await query<{ s: string; n: number }>(
    "SELECT derived_status s, COUNT(*) n FROM projects GROUP BY derived_status ORDER BY n DESC",
  );
  const byDistrict = await query<{ name: string; n: number; active: number }>(
    `SELECT d.name, COUNT(*) n, SUM(p.derived_status IN ('ongoing','ongoing_extended')) active
       FROM projects p JOIN geo_areas d ON d.id = p.district_id GROUP BY d.name, d.sort_order ORDER BY d.sort_order`,
  );
  const [lastImport] = await query<{ id: number; file_name: string; status: string; created_at: string; snapshot: string | null }>(
    `SELECT id, file_name, status, created_at, JSON_UNQUOTE(JSON_EXTRACT(stats_json, '$.asOf')) snapshot
       FROM imports ORDER BY id DESC LIMIT 1`,
  );

  return (
    <div className="space-y-8">
      {launchOpen.length > 0 && (
        <div role="status" className="flex flex-wrap items-start gap-3 rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm" data-launch-banner>
          <WarningCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-danger" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-ink">{launchOpen.length} launch item{launchOpen.length === 1 ? "" : "s"} need attention</p>
            <p className="text-ink-2">{launchOpen.slice(0, 3).map((i) => i.label).join(" · ")}{launchOpen.length > 3 ? " · …" : ""}</p>
          </div>
          <Link href="/admin/launch" className={btn({ variant: "secondary", size: "sm" })}>Open launch checklist</Link>
        </div>
      )}
      <PageHeader
        title="Dashboard"
        description="Sales pipeline and registry coverage at a glance. Every number is read live from the database; click a card to open the list behind it."
        actions={
          <>
            <Link href="/admin/leads/board" className={btn({ variant: "primary" })}>
              <Kanban size={20} aria-hidden />
              Kanban board
            </Link>
            <Link href="/admin/locations" className={btn({ variant: "secondary" })}>
              <MapPin size={20} aria-hidden />
              Review locations
            </Link>
          </>
        }
      />

      <section aria-labelledby="dash-crm" className="space-y-4">
        <SectionHeading id="dash-crm" eyebrow="Sales CRM">Projects, buyers and leads</SectionHeading>
        <StatGrid cols={6}>
          <Stat label="Total projects" value={projects.total} icon={Buildings} href="/admin/projects" />
          <Stat label="Published projects" value={projects.published} icon={Eye} tone="verified" href="/admin/projects" />
          <Stat label="Draft projects" value={projects.draft} icon={EyeSlash} hint="Not published" href="/admin/projects" />
          {m ? (
            <>
              <Stat label="Buyers" value={m.buyers} icon={AddressBook} href="/admin/buyers" />
              <Stat label="Leads" value={m.leads} icon={Target} href="/admin/leads" />
              <Stat label="New leads" value={m.newLeads} icon={Tray} tone="accent" href="/admin/leads?segment=new" />
              <Stat label="Active leads" value={m.activeLeads} icon={Target} href="/admin/leads?segment=active" />
              <Stat
                label="Follow-ups due"
                value={m.followUpsDue}
                icon={CalendarCheck}
                tone={m.followUpsOverdue > 0 ? "danger" : "default"}
                hint={m.followUpsOverdue > 0 ? `${m.followUpsOverdue.toLocaleString("en-IN")} overdue` : "Due by end of today (IST)"}
                href={m.followUpsOverdue > 0 ? "/admin/follow-ups?view=overdue" : "/admin/follow-ups?view=today"}
              />
              <Stat label="Site visits scheduled" value={m.visitsScheduled} icon={PersonSimpleWalk} href="/admin/site-visits" />
              <Stat label="Negotiations" value={m.negotiations} icon={Handshake} tone="indicative" href="/admin/negotiations" />
              <Stat label="Successful closures" value={m.won} icon={SealCheck} tone="verified" href="/admin/leads?segment=won" />
              <Stat label="Lost leads" value={m.lost} icon={XCircle} href="/admin/leads?segment=lost" />
            </>
          ) : null}
        </StatGrid>
        {!m && (
          <p className="flex items-start gap-1.5 text-sm text-indicative">
            <WarningCircle size={16} weight="fill" aria-hidden className="mt-0.5 shrink-0" />
            CRM figures are unavailable: the CRM database migration (032) has not been applied yet.
          </p>
        )}
      </section>

      <section aria-labelledby="dash-registry" className="space-y-4">
        <SectionHeading id="dash-registry" eyebrow="Registry">Coverage and map readiness</SectionHeading>
        <StatGrid cols={5}>
          <Stat label="RERA registrations" value={Number(totals.regs)} icon={Stack} />
          <Stat label="Projects" value={Number(totals.projects)} hint="1 per registration until phases are grouped" icon={Buildings} />
          <Stat label="On the map" value={Number(totals.mapped)} hint="Verified or geocoded locations" icon={CheckCircle} tone="verified" />
          <Stat label="Location pending" value={Number(totals.pending)} hint="No pin shown until reviewed" icon={CircleDashed} tone="indicative" />
          <Stat label="Developer entities" value={Number(totals.devs)} icon={UsersThree} />
        </StatGrid>

        <section className={`${cardCls} p-4`} aria-label="Latest import">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-ink">Latest import</h2>
              {lastImport ? (
                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-2">
                  <Link className="font-medium text-accent underline" href={`/admin/imports/${lastImport.id}`}>Import #{lastImport.id}</Link>
                  <span className="wrap-anywhere">{lastImport.file_name}</span>
                  <ImportStatusBadge status={lastImport.status} />
                  <span>Snapshot <span className="tabular-nums">{lastImport.snapshot ?? "Unavailable"}</span></span>
                  <span className="tabular-nums">{lastImport.created_at} UTC</span>
                </div>
              ) : null}
            </div>
            {lastImport && (
              <Link href="/admin/imports" className={btn({ variant: "secondary", size: "sm" })}>
                <UploadSimple size={16} aria-hidden />
                All imports
              </Link>
            )}
          </div>
          {!lastImport && (
            <div className="mt-3">
              <EmptyState
                icon={FileCsv}
                title="No imports yet"
                action={<Link className={btn({ variant: "secondary", size: "sm" })} href="/admin/imports">Import the registry CSV</Link>}
              >
                The map is built from the MahaRERA registry export; import it to get started.
              </EmptyState>
            </div>
          )}
        </section>

        <div className="grid gap-4 lg:grid-cols-2">
          <KeyValueTable caption="Projects by registry status" rows={byStatus.map((r) => [STATUS_LABEL[r.s] ?? r.s, Number(r.n)])} />
          <KeyValueTable
            caption="Projects by district (total · ongoing + extended)"
            rows={byDistrict.map((r) => [r.name, `${Number(r.n).toLocaleString("en-IN")} · ${Number(r.active).toLocaleString("en-IN")}`])}
          />
        </div>
      </section>
    </div>
  );
}

/** Spec §7: the Sales Agent dashboard. Every number and list is scoped to the agent's own leads on the server. */
async function AgentDashboard({ me }: { me: SessionUser }) {
  let m: CrmMetrics | null = null;
  let work: Awaited<ReturnType<typeof agentWorklist>> | null = null;
  try {
    [m, work] = await Promise.all([crmMetrics(me), agentWorklist(me)]);
  } catch (e) {
    console.error("[crm] agent dashboard unavailable:", e instanceof Error ? e.message : e);
  }
  return (
    <div className="space-y-8">
      <PageHeader
        title="Dashboard"
        description="Your assigned leads, today's follow-ups and upcoming site visits. You see only leads assigned to you."
        actions={
          <>
            <Link href="/admin/leads/board" className={btn({ variant: "primary" })}><Kanban size={20} aria-hidden />My pipeline</Link>
            <Link href="/admin/follow-ups" className={btn({ variant: "secondary" })}><CalendarCheck size={20} aria-hidden />Follow-ups</Link>
          </>
        }
      />
      {!m || !work ? (
        <EmptyState icon={WarningCircle} title="Your CRM dashboard is not available yet">
          The CRM database update has not been applied. Ask an administrator to run the migrations.
        </EmptyState>
      ) : (
        <>
          <StatGrid cols={4}>
            <Stat label="My assigned leads" value={m.leads} icon={Target} href="/admin/leads" />
            <Stat label="New leads" value={m.newLeads} icon={Tray} tone="accent" href="/admin/leads?segment=new" />
            <Stat label="Active leads" value={m.activeLeads} icon={Target} href="/admin/leads?segment=active" />
            <Stat label="Follow-ups due today" value={m.followUpsToday} icon={CalendarCheck} href="/admin/follow-ups?view=today" />
            <Stat label="Overdue follow-ups" value={m.followUpsOverdue} icon={WarningCircle} tone={m.followUpsOverdue ? "danger" : "default"} href="/admin/follow-ups?view=overdue" />
            <Stat label="Upcoming site visits" value={m.visitsScheduled} icon={PersonSimpleWalk} href="/admin/site-visits" />
            <Stat label="Negotiations" value={m.negotiations} icon={Handshake} tone="indicative" href="/admin/negotiations" />
            <Stat label="Successful closures" value={m.won} icon={SealCheck} tone="verified" href="/admin/leads?segment=won" />
          </StatGrid>

          <div className="grid gap-4 lg:grid-cols-2">
            <section aria-labelledby="agent-fu" className={`${cardCls} p-4`}>
              <h2 id="agent-fu" className="font-display text-lg font-semibold text-ink">Follow-ups due today and overdue</h2>
              {work.followUps.length === 0 ? (
                <p className="mt-2 text-sm text-ink-3">Nothing due. Well done.</p>
              ) : (
                <ul className="mt-3 divide-y divide-line">
                  {work.followUps.map((f) => (
                    <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                      <Link href={`/admin/leads/${f.enquiry_id}#follow-ups`} className="font-medium text-accent underline">{f.lead_name}</Link>
                      <span className="text-ink-2">{optionLabel(f.fu_type)}</span>
                      <span className={`tabular-nums ${Number(f.overdue) ? "font-semibold text-danger" : "text-ink-2"}`}>
                        {Number(f.overdue) ? "Overdue · " : ""}{formatIst(f.due_at)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section aria-labelledby="agent-visits" className={`${cardCls} p-4`}>
              <h2 id="agent-visits" className="font-display text-lg font-semibold text-ink">Upcoming site visits</h2>
              {work.visits.length === 0 ? (
                <p className="mt-2 text-sm text-ink-3">No visits scheduled.</p>
              ) : (
                <ul className="mt-3 divide-y divide-line">
                  {work.visits.map((v) => (
                    <li key={v.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                      <Link href={`/admin/leads/${v.enquiry_id}#visits`} className="font-medium text-accent underline">{v.lead_name}</Link>
                      <span className="truncate text-ink-2">{v.project_name ?? "Project not set"}</span>
                      <span className="tabular-nums text-ink-2">{formatIst(v.visit_at)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section aria-labelledby="agent-recent" className={`${cardCls} p-4`}>
            <h2 id="agent-recent" className="font-display text-lg font-semibold text-ink">My open leads (newest first)</h2>
            {work.recent.length === 0 ? (
              <p className="mt-2 text-sm text-ink-3">No open leads are assigned to you yet. New leads appear here once an administrator assigns them.</p>
            ) : (
              <ul className="mt-3 divide-y divide-line">
                {work.recent.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                    <Link href={`/admin/leads/${l.id}`} className="font-medium text-accent underline">{l.name}</Link>
                    <span className="truncate text-ink-2">{l.project_name ?? "General enquiry"}</span>
                    <StageBadge stage={l.stage} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
