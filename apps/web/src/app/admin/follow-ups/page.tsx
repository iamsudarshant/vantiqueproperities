import Link from "next/link";
import { PageHeader, Pager, SegmentLinks } from "@/components/admin/Page";
import { TableFilters } from "@/components/admin/TableFilters";
import { ActionForm } from "@/components/crm/ActionForm";
import { CrmStatusBadge, StageBadge } from "@/components/crm/Badges";
import { CalendarCheck } from "@/components/icons";
import { cardCls, EmptyState, inputCls, labelCls } from "@/components/ui";
import { filterParams, parseFilters } from "@/lib/admin-filters";
import { requireRole } from "@/lib/authz";
import { FOLLOW_UP_VIEWS, listFollowUps, type FollowUpView } from "@/lib/crm/follow-ups";
import { assignableStaff } from "@/lib/crm/leads";
import { formatIst, optionLabel } from "@/lib/crm/options";
import { canManageCrm } from "@/lib/crm/scope";
import { completeFollowUpAction } from "../leads/actions";

export const dynamic = "force-dynamic";
const PER_PAGE = 50;

/** Follow-up reminders (spec §6.1 column 3): overdue, due today, upcoming and closed. Scoped on the server. */
export default async function FollowUpsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  const manage = canManageCrm(me);
  const sp = await searchParams;
  const rawView = Array.isArray(sp.view) ? sp.view[0] : sp.view;
  const view: FollowUpView = rawView && rawView in FOLLOW_UP_VIEWS ? (rawView as FollowUpView) : "today";
  const staff = manage ? await assignableStaff() : [];
  const f = parseFilters(sp, { selects: { agent: staff.map((s) => String(s.id)) } });
  const { rows, total, counts } = await listFollowUps(me, view, {
    assignee: f.sel.agent ? Number(f.sel.agent) : null, limit: PER_PAGE, offset: (f.page - 1) * PER_PAGE,
  });
  const pages = Math.ceil(total / PER_PAGE);
  const href = (v: FollowUpView, page?: number) => {
    const p = new URLSearchParams({ view: v, ...(f.sel.agent ? { agent: f.sel.agent } : {}) });
    if (page && page > 1) p.set("page", String(page));
    return `/admin/follow-ups?${p}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Follow-ups" description={`Times are India Standard Time. ${manage ? "All agents' follow-ups; filter by agent." : "Follow-ups on your leads."}`} />
      <SegmentLinks
        label="Follow-up views"
        items={(Object.keys(FOLLOW_UP_VIEWS) as FollowUpView[]).map((v) => ({ href: href(v), label: FOLLOW_UP_VIEWS[v], active: v === view, count: counts[v] }))}
      />
      {manage && (
        <TableFilters
          label="Filter follow-ups"
          values={filterParams(f)}
          keep={{ view }}
          fields={[{ kind: "select", name: "agent", label: "Sales agent", options: staff.map((s) => ({ value: String(s.id), label: s.label })), allLabel: "Anyone" }]}
        />
      )}
      {rows.length === 0 ? (
        <EmptyState icon={CalendarCheck} title={view === "overdue" ? "Nothing overdue" : "No follow-ups here"}>
          Schedule follow-ups from a lead&apos;s page.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {rows.map((fu) => (
            <li key={fu.id} className={`${cardCls} p-4`} data-follow-up={fu.id}>
              <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link href={`/admin/leads/${fu.enquiry_id}#follow-ups`} className="font-semibold text-accent underline">{fu.lead_name}</Link>
                    <span className="text-xs text-ink-3">Lead #{fu.enquiry_id}</span>
                    <StageBadge stage={fu.stage} />
                  </div>
                  <p className={`text-sm tabular-nums ${view === "overdue" ? "font-semibold text-danger" : "text-ink"}`}>
                    {view === "overdue" ? "Overdue · " : ""}{formatIst(fu.due_at)} · {optionLabel(fu.fu_type)}
                  </p>
                  <p className="text-xs text-ink-2">{fu.project_name ?? "General enquiry"}{fu.assignee ? ` · ${fu.assignee}` : ""}</p>
                  {fu.notes && <p className="wrap-anywhere whitespace-pre-wrap text-sm text-ink-2">{fu.notes}</p>}
                  {fu.status !== "pending" && (
                    <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
                      <CrmStatusBadge status={fu.status} />{formatIst(fu.completed_at)}{fu.outcome_notes ? ` · ${fu.outcome_notes}` : ""}
                    </p>
                  )}
                </div>
                {fu.status === "pending" && (
                  <ActionForm action={completeFollowUpAction} hidden={{ followUpId: fu.id }} submitLabel="Close follow-up" pendingLabel="Saving…" variant="secondary" className="rounded-md bg-surface-2 p-3" label={`Close follow-up ${fu.id}`}>
                    <div className="grid gap-2 sm:grid-cols-[130px_minmax(0,1fr)]">
                      <div>
                        <label htmlFor={`fu-${fu.id}-st`} className={labelCls}>Result</label>
                        <select id={`fu-${fu.id}-st`} name="status" defaultValue="done" className={`${inputCls} mt-1`}>
                          {["done", "missed", "cancelled"].map((s) => <option key={s} value={s}>{optionLabel(s)}</option>)}
                        </select>
                      </div>
                      <div>
                        <label htmlFor={`fu-${fu.id}-out`} className={labelCls}>Outcome</label>
                        <input id={`fu-${fu.id}-out`} name="outcomeNotes" maxLength={2000} className={`${inputCls} mt-1`} />
                      </div>
                    </div>
                  </ActionForm>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <Pager prev={f.page > 1 ? href(view, f.page - 1) : null} next={f.page < pages ? href(view, f.page + 1) : null} />
    </div>
  );
}
