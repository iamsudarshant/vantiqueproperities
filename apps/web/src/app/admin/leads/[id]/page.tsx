import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, PageHeader, SectionCard, capitalize } from "@/components/admin/Page";
import { ActionForm } from "@/components/crm/ActionForm";
import { CrmStatusBadge, PriorityBadge, StageBadge } from "@/components/crm/Badges";
import { Archive, ArrowSquareOut, CalendarCheck, Envelope, FloppyDisk, Handshake, NotePencil, PersonSimpleWalk, Phone, SealCheck, WhatsappLogo, Warning } from "@/components/icons";
import { btn, cardCls, inputCls, labelCls } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { leadClosing } from "@/lib/crm/closing";
import { leadFollowUps } from "@/lib/crm/follow-ups";
import { assignableStaff, getLead, leadContacts, leadStageHistory, leadTimeline, type TimelineEntry } from "@/lib/crm/leads";
import { leadOffers } from "@/lib/crm/negotiations";
import {
  CLOSING_DOCUMENTS, CONTACT_METHODS, CONTACT_OUTCOMES, DOC_STATUSES, FOLLOW_UP_TYPES, OFFER_STATUSES, STEP_STATUSES, VERIFICATION_STATUSES,
  formatDay, formatIst, isPastUtc, optionLabel, utcSqlToIstLocal,
} from "@/lib/crm/options";
import { allowedTargets, daysSince, PRIORITIES, STAGE_LABEL, isStage, sourceLabel } from "@/lib/crm/pipeline";
import { canManageCrm, isAdmin } from "@/lib/crm/scope";
import { leadVisits } from "@/lib/crm/visits";
import { formatInr } from "@/lib/format";
import {
  addFollowUpAction, addOfferAction, archiveLeadAction, completeFollowUpAction, logContactAction, markSpamAction, moveStageFormAction,
  saveClosingAction, scheduleVisitAction, setDocumentAction, updateLeadMetaAction, updateVisitAction,
} from "../actions";

export const dynamic = "force-dynamic";

function waNumber(phone: string) {
  const d = phone.replace(/\D/g, "");
  return d.length === 10 ? `91${d}` : d;
}

const dt = "text-xs font-semibold uppercase tracking-wide text-ink-2";
const selectCls = `${inputCls} mt-1`;

function Select({ id, name, label, options, value, labels, required, hint }: {
  id: string; name: string; label: string; options: readonly string[]; value?: string | null; labels?: (v: string) => string; required?: boolean; hint?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className={labelCls}>{label}</label>
      <select id={id} name={name} defaultValue={value ?? options[0]} required={required} className={selectCls} aria-describedby={hint ? `${id}-hint` : undefined}>
        {options.map((o) => <option key={o} value={o}>{labels ? labels(o) : optionLabel(o)}</option>)}
      </select>
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

function Text({ id, name, label, type = "text", hint, defaultValue, placeholder, required, maxLength = 2000 }: {
  id: string; name: string; label: string; type?: string; hint?: string; defaultValue?: string | null; placeholder?: string; required?: boolean; maxLength?: number;
}) {
  return (
    <div>
      <label htmlFor={id} className={labelCls}>{label}</label>
      <input id={id} name={name} type={type} defaultValue={defaultValue ?? undefined} placeholder={placeholder} required={required} maxLength={maxLength}
        className={selectCls} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

function Notes({ id, name, label, hint, rows = 2, placeholder }: { id: string; name: string; label: string; hint?: string; rows?: number; placeholder?: string }) {
  return (
    <div>
      <label htmlFor={id} className={labelCls}>{label}</label>
      <textarea id={id} name={name} rows={rows} maxLength={2000} placeholder={placeholder} className={selectCls} aria-describedby={hint ? `${id}-hint` : undefined} />
      {hint && <p id={`${id}-hint`} className="mt-1 text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

function describe(e: TimelineEntry): string {
  const p = e.payload;
  const s = (k: string) => (p[k] == null ? "" : String(p[k]));
  switch (e.kind) {
    case "created": return `Lead created (${optionLabel(s("type")) || "enquiry"}${p.source ? `, ${sourceLabel(s("source"))}` : ""}${p.by === "staff" ? ", by staff" : ""})`;
    case "stage": return `Stage: ${isStage(p.from) ? STAGE_LABEL[p.from] : s("from")} → ${isStage(p.to) ? STAGE_LABEL[p.to] : s("to")}${p.reason ? ` (${s("reason")})` : ""}`;
    case "status": return `Status set to ${capitalize(s("status"))}`;
    case "assigned": return p.to == null ? "Unassigned" : "Assigned to a sales agent";
    case "priority": return `Priority: ${optionLabel(s("from"))} → ${optionLabel(s("to"))}`;
    case "note": return "Note";
    case "contact": return `Contact: ${optionLabel(s("method"))}, ${optionLabel(s("outcome")).toLowerCase()}`;
    case "follow_up": return `Follow-up scheduled (${optionLabel(s("type"))}) for ${formatIst(s("due"))}`;
    case "follow_up_done": return `Follow-up ${optionLabel(s("status")).toLowerCase()}`;
    case "visit": return `Site visit scheduled for ${formatIst(s("at"))}`;
    case "visit_update": return `Site visit ${optionLabel(s("status")).toLowerCase()}${p.newVisitId ? `, new time ${formatIst(s("at"))}` : ""}`;
    case "offer": return `Negotiation: ${optionLabel(s("status"))}${p.offered ? `, offered ${formatInr(Number(p.offered))}` : ""}${p.expected ? `, expected ${formatInr(Number(p.expected))}` : ""}`;
    case "closing": return "Closing details updated";
    case "document": return `Document “${s("doc")}”: ${optionLabel(s("status")).toLowerCase()}`;
    case "notify_failed": return "Sales-inbox email could not be sent";
    case "archived": return `Lead archived${p.reason ? ` (${s("reason")})` : ""}`;
    default: return capitalize(e.kind);
  }
}

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireRole("agent");
  const { id: raw } = await params;
  const id = /^\d{1,15}$/.test(raw) ? Number(raw) : 0;
  const lead = await getLead(me, id);
  if (!lead) notFound();
  const manage = canManageCrm(me);
  const [timeline, history, contacts, followUps, visits, offers, closing, staff] = await Promise.all([
    leadTimeline(id), leadStageHistory(id), leadContacts(id), leadFollowUps(id), leadVisits(id), leadOffers(id), leadClosing(id),
    manage ? assignableStaff() : Promise.resolve([]),
  ]);
  const targets = allowedTargets(lead.stage, me.role);
  const days = daysSince(lead.stage_changed_at ?? lead.created_at);
  const utm = lead.utm_json ? Object.values(JSON.parse(lead.utm_json) as Record<string, string>).filter(Boolean).join(" / ") : "";
  const hidden = { id: lead.id };
  const staffOptions = (current: number | null) => {
    const list = staff.map((s) => ({ id: s.id, label: `${s.label}${s.role === "admin" ? " (admin)" : ""}` }));
    if (current != null && !list.some((s) => s.id === current)) list.unshift({ id: current, label: `${lead.assignee ?? `User ${current}`} (not assignable)` });
    return list;
  };
  const docs = closing?.documents ?? CLOSING_DOCUMENTS.map((d) => ({ doc_type: d, status: "required", notes: null, updated_at: "" }));

  return (
    <div className="space-y-6" data-lead-page={lead.id}>
      <PageHeader
        back={{ href: "/admin/leads", label: "All leads" }}
        title={lead.name}
        description={
          <>Lead #{lead.id} · received {formatIst(lead.created_at)} · {sourceLabel(lead.lead_source)}{lead.subject ? ` · Contact us: ${lead.subject}` : ""}</>
        }
        actions={<Link href="/admin/leads/board" className={btn({ variant: "secondary", size: "sm" })}>Kanban board</Link>}
      >
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <StageBadge stage={lead.stage} spam={lead.status === "spam"} />
          <PriorityBadge priority={lead.priority} showNormal />
          {days != null && <span className="text-xs text-ink-2">{days} day{days === 1 ? "" : "s"} in this stage</span>}
          {lead.lost_reason && lead.stage === "lost" && <Badge tone="neutral">Reason: {lead.lost_reason}</Badge>}
          {lead.on_hold_until && lead.stage === "on_hold" && <Badge tone="neutral">On hold until {formatDay(lead.on_hold_until)}</Badge>}
        </div>
      </PageHeader>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-6">
          {/* Buyer and enquiry */}
          <section className={`${cardCls} space-y-4 p-4 md:p-5`} aria-labelledby="lead-buyer">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="lead-buyer" className="font-display text-lg font-semibold text-ink">Buyer and enquiry</h2>
              {lead.buyer_id && <Link href={`/admin/buyers/${lead.buyer_id}`} className="text-sm font-medium text-accent underline">Buyer profile</Link>}
            </div>
            {(lead.phone || lead.email) && (
              <div className="flex flex-wrap gap-2">
                {lead.phone && (
                  <a href={`tel:${lead.phone}`} className={btn({ variant: "secondary", size: "sm" })}><Phone size={16} aria-hidden /><span className="tabular-nums">{lead.phone}</span></a>
                )}
                {lead.phone && (
                  <a href={`https://wa.me/${waNumber(lead.phone)}`} target="_blank" rel="noopener noreferrer" className={btn({ variant: "secondary", size: "sm" })}>
                    <WhatsappLogo size={16} aria-hidden />WhatsApp<span className="sr-only">(opens in a new tab)</span>
                  </a>
                )}
                {lead.email && (
                  <a href={`mailto:${lead.email}`} className={btn({ variant: "secondary", size: "sm", className: "max-w-full" })}><Envelope size={16} aria-hidden /><span className="truncate">{lead.email}</span></a>
                )}
              </div>
            )}
            <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
              <div>
                <dt className={dt}>Project</dt>
                <dd className="mt-0.5">
                  {lead.project_slug ? (
                    <Link href={`/projects/${lead.project_slug}`} className="inline-flex items-center gap-1 text-accent underline">{lead.project_name}<ArrowSquareOut size={16} aria-hidden /></Link>
                  ) : "General enquiry"}
                  {lead.project_id != null && (
                    <Link href={`/admin/projects/${lead.project_id}#audience`} className="mt-0.5 block text-xs font-medium text-ink-2 underline hover:text-ink">
                      Visitors &amp; leads<span className="sr-only"> for {lead.project_name ?? "this project"}</span>
                    </Link>
                  )}
                </dd>
              </div>
              <div><dt className={dt}>Enquiry type</dt><dd className="mt-0.5 text-ink">{capitalize(lead.enquiry_type)}</dd></div>
              <div><dt className={dt}>Budget</dt><dd className="mt-0.5 text-ink">{lead.budget_band ?? "Not given"}</dd></div>
              <div><dt className={dt}>Best time</dt><dd className="mt-0.5 text-ink">{lead.preferred_time ?? "Any time"}</dd></div>
              <div><dt className={dt}>Assigned to</dt><dd className="mt-0.5 text-ink">{lead.assignee ?? <span className="text-indicative">Unassigned</span>}</dd></div>
              <div><dt className={dt}>Last contact</dt><dd className="mt-0.5 text-ink">{formatIst(lead.last_contact_at)}</dd></div>
              <div><dt className={dt}>Next follow-up</dt><dd className="mt-0.5 text-ink">{formatIst(lead.next_follow_up_at)}</dd></div>
              <div><dt className={dt}>Email alert</dt><dd className={`mt-0.5 ${lead.notified_at ? "text-ink" : "text-indicative"}`}>{lead.notified_at ? "Sent" : "Not sent"}</dd></div>
              {utm && <div><dt className={dt}>Campaign</dt><dd className="wrap-anywhere mt-0.5 text-ink">{utm}</dd></div>}
            </dl>
            {lead.message && <blockquote className="whitespace-pre-wrap rounded-md border-l-2 border-line-strong bg-surface-2 px-3 py-2 text-sm text-ink">{lead.message}</blockquote>}
          </section>

          {/* Contact log */}
          <SectionCard id="contacts" title="Contact log" description="Every call, message or meeting with the buyer. The first contact moves a new lead to Contacted.">
            <ActionForm action={logContactAction} hidden={hidden} submitLabel="Log contact" pendingLabel="Saving…" resetOnSuccess label="Log a contact" icon={<Phone size={16} aria-hidden />}>
              <div className="grid gap-3 sm:grid-cols-3">
                <Select id="c-method" name="method" label="Method" options={CONTACT_METHODS} />
                <Select id="c-outcome" name="outcome" label="Outcome" options={CONTACT_OUTCOMES} />
                <Text id="c-at" name="contactedAt" type="datetime-local" label="When (IST)" hint="Leave empty for now." />
              </div>
              <Notes id="c-notes" name="notes" label="Agent notes" placeholder="What was discussed" />
            </ActionForm>
            {contacts.length > 0 && (
              <ul className="divide-y divide-line text-sm">
                {contacts.map((c) => (
                  <li key={c.id} className="py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{optionLabel(c.method)}</span>
                      <CrmStatusBadge status={c.outcome} />
                      <span className="text-xs text-ink-3">{formatIst(c.contacted_at)}{c.actor ? ` · ${c.actor}` : ""}</span>
                    </div>
                    {c.notes && <p className="wrap-anywhere mt-1 whitespace-pre-wrap text-ink-2">{c.notes}</p>}
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          {/* Follow-ups */}
          <SectionCard id="follow-ups" title="Follow-ups" description="Schedule as many as needed. Closing one keeps its original notes and adds the outcome.">
            <ActionForm action={addFollowUpAction} hidden={hidden} submitLabel="Schedule follow-up" pendingLabel="Scheduling…" resetOnSuccess label="Schedule a follow-up" icon={<CalendarCheck size={16} aria-hidden />}>
              <div className={`grid gap-3 ${manage ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                <Text id="f-due" name="dueAt" type="datetime-local" label="Date and time (IST)" required />
                <Select id="f-type" name="type" label="Type" options={FOLLOW_UP_TYPES} />
                {manage && (
                  <div>
                    <label htmlFor="f-assignee" className={labelCls}>Assigned agent</label>
                    <select id="f-assignee" name="assignedTo" defaultValue={lead.assigned_to ?? ""} className={selectCls}>
                      <option value="">Lead&apos;s agent</option>
                      {staffOptions(null).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <Notes id="f-notes" name="notes" label="Follow-up notes" />
            </ActionForm>
            {followUps.length > 0 && (
              <ul className="divide-y divide-line text-sm">
                {followUps.map((fu) => {
                  const overdue = fu.status === "pending" && isPastUtc(fu.due_at);
                  return (
                    <li key={fu.id} className="space-y-2 py-3" data-follow-up={fu.id}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className={`font-medium tabular-nums ${overdue ? "text-danger" : "text-ink"}`}>{overdue ? "Overdue · " : ""}{formatIst(fu.due_at)}</span>
                        <span className="text-ink-2">{optionLabel(fu.fu_type)}</span>
                        <CrmStatusBadge status={fu.status} />
                        {fu.assignee && <span className="text-xs text-ink-3">{fu.assignee}</span>}
                      </div>
                      {fu.notes && <p className="wrap-anywhere whitespace-pre-wrap text-ink-2">{fu.notes}</p>}
                      {fu.outcome_notes && <p className="wrap-anywhere whitespace-pre-wrap text-ink-2"><span className="font-medium text-ink">Outcome:</span> {fu.outcome_notes}</p>}
                      {fu.status === "pending" && (
                        <ActionForm action={completeFollowUpAction} hidden={{ followUpId: fu.id }} submitLabel="Close follow-up" pendingLabel="Saving…" variant="secondary" label={`Close follow-up ${fu.id}`} className="rounded-md bg-surface-2 p-3">
                          <div className="grid gap-3 sm:grid-cols-[160px_minmax(0,1fr)]">
                            <Select id={`fu-${fu.id}-status`} name="status" label="Result" options={["done", "missed", "cancelled"]} />
                            <Text id={`fu-${fu.id}-outcome`} name="outcomeNotes" label="Outcome notes" />
                          </div>
                        </ActionForm>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>

          {/* Site visits */}
          <SectionCard id="visits" title="Site visits" description="Scheduling a visit moves the lead to Site visit scheduled. A reschedule keeps the old visit in the history.">
            <ActionForm action={scheduleVisitAction} hidden={hidden} submitLabel="Schedule visit" pendingLabel="Scheduling…" resetOnSuccess label="Schedule a site visit" icon={<PersonSimpleWalk size={16} aria-hidden />}>
              <div className={`grid gap-3 ${manage ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                <Text id="v-at" name="visitAt" type="datetime-local" label="Date and time (IST)" required />
                <Text id="v-project" name="project" label="Project" hint={lead.project_name ? `Default: ${lead.project_name}` : "Slug, project link or MahaRERA number"} maxLength={300} />
                {manage && (
                  <div>
                    <label htmlFor="v-assignee" className={labelCls}>Assigned agent</label>
                    <select id="v-assignee" name="assignedTo" defaultValue={lead.assigned_to ?? ""} className={selectCls}>
                      <option value="">Lead&apos;s agent</option>
                      {staffOptions(null).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                    </select>
                  </div>
                )}
              </div>
              <Notes id="v-notes" name="notes" label="Notes" placeholder="Meeting point, who is coming" />
            </ActionForm>
            {visits.length > 0 && (
              <ul className="divide-y divide-line text-sm">
                {visits.map((v) => (
                  <li key={v.id} className="space-y-2 py-3" data-visit={v.id}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium tabular-nums text-ink">{formatIst(v.visit_at)}</span>
                      <CrmStatusBadge status={v.status} />
                      <span className="text-ink-2">{v.project_name ?? "Project not set"}</span>
                      {v.assignee && <span className="text-xs text-ink-3">{v.assignee}</span>}
                    </div>
                    {v.notes && <p className="wrap-anywhere whitespace-pre-wrap text-ink-2">{v.notes}</p>}
                    {v.feedback && <p className="wrap-anywhere whitespace-pre-wrap text-ink-2"><span className="font-medium text-ink">Feedback:</span> {v.feedback}</p>}
                    {v.status === "scheduled" && (
                      <ActionForm action={updateVisitAction} hidden={{ visitId: v.id }} submitLabel="Update visit" pendingLabel="Saving…" variant="secondary" label={`Update visit ${v.id}`} className="rounded-md bg-surface-2 p-3">
                        <div className="grid gap-3 sm:grid-cols-3">
                          <Select id={`v-${v.id}-status`} name="status" label="Status" options={["completed", "rescheduled", "cancelled", "no_show", "scheduled"]} />
                          <Text id={`v-${v.id}-new`} name="newVisitAt" type="datetime-local" label="New time (if rescheduled)" defaultValue={utcSqlToIstLocal(v.visit_at)} />
                          <Text id={`v-${v.id}-feedback`} name="feedback" label="Feedback" />
                        </div>
                      </ActionForm>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </SectionCard>

          {/* Negotiation */}
          <SectionCard id="negotiation" title="Negotiation / offer" description="Each update is kept; the newest is the current position. Prices in rupees (85,00,000 · 85 L · 0.85 Cr).">
            <ActionForm action={addOfferAction} hidden={hidden} submitLabel="Record update" pendingLabel="Saving…" resetOnSuccess label="Record a negotiation update" icon={<Handshake size={16} aria-hidden />}>
              <div className="grid gap-3 sm:grid-cols-3">
                <Text id="n-offered" name="offeredPrice" label="Offered price (₹)" maxLength={30} />
                <Text id="n-expected" name="expectedPrice" label="Buyer's expected price (₹)" maxLength={30} />
                <Select id="n-status" name="status" label="Offer status" options={OFFER_STATUSES} />
              </div>
              <Notes id="n-notes" name="notes" label="Negotiation notes" />
            </ActionForm>
            {offers.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm tabular-nums">
                  <caption className="sr-only">Negotiation history</caption>
                  <thead><tr className="text-left text-xs uppercase tracking-wide text-ink-2"><th className="py-1 pr-3">When</th><th className="py-1 pr-3">Status</th><th className="py-1 pr-3">Offered</th><th className="py-1 pr-3">Expected</th><th className="py-1">Notes</th></tr></thead>
                  <tbody className="divide-y divide-line">
                    {offers.map((o) => (
                      <tr key={o.id}>
                        <td className="py-2 pr-3 whitespace-nowrap text-ink-2">{formatIst(o.created_at)}{o.actor ? <span className="block text-xs text-ink-3">{o.actor}</span> : null}</td>
                        <td className="py-2 pr-3"><CrmStatusBadge status={o.offer_status} /></td>
                        <td className="py-2 pr-3 whitespace-nowrap">{o.offered_price ? formatInr(o.offered_price) : "–"}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{o.expected_price ? formatInr(o.expected_price) : "–"}</td>
                        <td className="wrap-anywhere py-2 text-ink-2">{o.notes ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>

          {/* Closing */}
          <SectionCard id="closing" title="Documentation & closing" description="Track status only. Never upload documents or type ID numbers (PAN, Aadhaar) here.">
            <ActionForm action={saveClosingAction} hidden={hidden} submitLabel="Save closing details" pendingLabel="Saving…" label="Closing details" icon={<SealCheck size={16} aria-hidden />}>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Select id="cl-verify" name="verificationStatus" label="Verification" options={VERIFICATION_STATUSES} value={closing?.verification_status} />
                <Select id="cl-booking" name="bookingStatus" label="Booking" options={STEP_STATUSES} value={closing?.booking_status} />
                <Select id="cl-agreement" name="agreementStatus" label="Agreement" options={STEP_STATUSES} value={closing?.agreement_status} />
                <Select id="cl-payment" name="paymentStatus" label="Payment" options={STEP_STATUSES} value={closing?.payment_status} />
                <Text id="cl-expected" name="expectedClosingDate" type="date" label="Expected closing" defaultValue={closing?.expected_closing_date} />
                <Text id="cl-actual" name="actualClosingDate" type="date" label="Actual closing" defaultValue={closing?.actual_closing_date} />
              </div>
              <Notes id="cl-notes" name="notes" label="Closing notes" />
            </ActionForm>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <caption className="pb-2 text-left font-semibold text-ink">Required documents</caption>
                <tbody className="divide-y divide-line">
                  {docs.map((d) => (
                    <tr key={d.doc_type}>
                      <th scope="row" className="py-2 pr-3 text-left font-normal text-ink">{d.doc_type}</th>
                      <td className="py-2 pr-3"><CrmStatusBadge status={d.status} /></td>
                      <td className="wrap-anywhere py-2 text-xs text-ink-2">{d.notes ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ActionForm action={setDocumentAction} hidden={hidden} submitLabel="Update document" pendingLabel="Saving…" variant="secondary" resetOnSuccess label="Update a document status">
              <div className="grid gap-3 sm:grid-cols-3">
                <Select id="d-type" name="docType" label="Document" options={docs.map((d) => d.doc_type)} labels={(v) => v} />
                <Select id="d-status" name="status" label="Status" options={DOC_STATUSES} />
                <Text id="d-notes" name="notes" label="Note (no ID numbers)" maxLength={500} />
              </div>
              <Text id="d-custom" name="customDoc" label="Other document (optional)" hint="Adds a document that is not in the list." maxLength={60} />
            </ActionForm>
          </SectionCard>

          {/* Timeline */}
          <SectionCard id="timeline" title="Activity timeline" description="Everything that happened on this lead, newest first. History is never edited.">
            {timeline.length === 0 ? (
              <p className="text-sm text-ink-3">No activity yet.</p>
            ) : (
              <ol className="relative space-y-3 border-l border-line pl-4 text-sm" data-timeline>
                {timeline.map((t) => (
                  <li key={t.id} className="relative">
                    <span aria-hidden className="absolute -left-[21px] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-surface bg-accent" />
                    <p className="text-ink">{describe(t)}</p>
                    {typeof t.payload.text === "string" && <p className="wrap-anywhere mt-0.5 whitespace-pre-wrap text-ink-2">{t.payload.text}</p>}
                    <p className="mt-0.5 text-xs text-ink-3">{formatIst(t.created_at)}{t.actor ? ` · ${t.actor}` : ""}</p>
                  </li>
                ))}
              </ol>
            )}
          </SectionCard>
        </div>

        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start" aria-label="Lead actions">
          <section className={`${cardCls} p-4`} aria-labelledby="stage-title">
            <h2 id="stage-title" className="font-display text-base font-semibold text-ink">Pipeline stage</h2>
            <p className="mt-1 text-sm text-ink-2">Now: <strong>{STAGE_LABEL[lead.stage]}</strong></p>
            {targets.length === 0 ? (
              <p className="mt-2 text-sm text-ink-3">{lead.stage === "won" || lead.stage === "lost" ? "Only an administrator can reopen this lead." : "No moves available."}</p>
            ) : (
              <ActionForm action={moveStageFormAction} hidden={{ id: lead.id, from: lead.stage }} submitLabel="Move" pendingLabel="Moving…" className="mt-3" label="Move lead">
                <div>
                  <label htmlFor="stage-to" className={labelCls}>Move to</label>
                  <select id="stage-to" name="to" defaultValue="" required className={selectCls} aria-label={`Stage of lead ${lead.id}`}>
                    <option value="" disabled>Choose a stage…</option>
                    {targets.map((t) => <option key={t} value={t}>{STAGE_LABEL[t]}</option>)}
                  </select>
                </div>
                <Text id="stage-reason" name="reason" label="Reason or note" hint="Recorded in the stage history (required context for Lost)." maxLength={300} />
                <Text id="stage-hold" name="onHoldUntil" type="date" label="On hold until" hint="Only used when moving to On hold." />
              </ActionForm>
            )}
            {history.length > 0 && (
              <details className="mt-3 text-sm">
                <summary className="cursor-pointer font-medium text-accent">Stage history ({history.length})</summary>
                <ol className="mt-2 space-y-1.5">
                  {history.map((h) => (
                    <li key={h.id} className="text-ink-2">
                      {h.from_stage && isStage(h.from_stage) ? `${STAGE_LABEL[h.from_stage]} → ` : ""}{isStage(h.to_stage) ? STAGE_LABEL[h.to_stage] : h.to_stage}
                      <span className="block text-xs text-ink-3">{formatIst(h.created_at)}{h.actor ? ` · ${h.actor}` : " · system"}{h.reason ? ` · ${h.reason}` : ""}</span>
                    </li>
                  ))}
                </ol>
              </details>
            )}
          </section>

          <section className={`${cardCls} p-4`} aria-labelledby="meta-title">
            <h2 id="meta-title" className="font-display text-base font-semibold text-ink">{manage ? "Assignment, priority and notes" : "Priority and notes"}</h2>
            <ActionForm action={updateLeadMetaAction} hidden={hidden} submitLabel="Update" pendingLabel="Updating…" resetOnSuccess={false} className="mt-3" label="Update lead"
              icon={<FloppyDisk size={16} aria-hidden />}>
              {manage && (
                <div>
                  <label htmlFor="meta-assignee" className={labelCls}>Assigned to</label>
                  <select id="meta-assignee" name="assignedTo" defaultValue={lead.assigned_to ?? ""} className={selectCls} aria-label={`Assignee of lead ${lead.id}`}>
                    <option value="">Unassigned</option>
                    {staffOptions(lead.assigned_to).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                </div>
              )}
              <Select id="meta-priority" name="priority" label="Priority" options={PRIORITIES} value={lead.priority} />
              <div>
                <label htmlFor="meta-note" className={labelCls}>Note</label>
                <textarea id="meta-note" name="note" rows={2} maxLength={2000} className={selectCls} aria-label={`Note for lead ${lead.id}`}
                  placeholder="e.g. Called, wants a site visit on Saturday" aria-describedby="meta-note-hint" />
                <p id="meta-note-hint" className="mt-1 text-xs text-ink-3">Optional. Saved to the timeline with your name.</p>
              </div>
            </ActionForm>
          </section>

          {manage && (
            <section className={`${cardCls} space-y-3 p-4`} aria-labelledby="admin-actions">
              <h2 id="admin-actions" className="font-display text-base font-semibold text-ink">More actions</h2>
              {lead.status !== "spam" && (
                <ActionForm action={markSpamAction} hidden={hidden} submitLabel="Mark as spam" pendingLabel="Saving…" variant="danger" icon={<Warning size={16} aria-hidden />}
                  confirm="Mark this lead as spam? It moves to Lost and is flagged as spam." label="Mark as spam" />
              )}
              {isAdmin(me) && (
                <ActionForm action={archiveLeadAction} hidden={hidden} submitLabel="Archive lead" pendingLabel="Archiving…" variant="danger" icon={<Archive size={16} aria-hidden />}
                  confirm="Archive this lead? It disappears from every list; its history is kept and it can be restored from the database." label="Archive lead">
                  <Text id="archive-reason" name="reason" label="Reason" maxLength={300} />
                </ActionForm>
              )}
              <p className="flex items-start gap-1.5 text-xs text-ink-3"><NotePencil size={14} aria-hidden className="mt-0.5 shrink-0" />Every change is recorded in the audit log.</p>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
