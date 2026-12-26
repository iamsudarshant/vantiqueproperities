import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, PageHeader, SectionCard, capitalize, tableCls, tableWrapCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { ActionForm } from "@/components/crm/ActionForm";
import { PriorityBadge, StageBadge } from "@/components/crm/Badges";
import { BuyerFields } from "@/components/crm/BuyerFields";
import { Archive, Envelope, FloppyDisk, Phone, Plus, WhatsappLogo } from "@/components/icons";
import { btn, cardCls, inputCls, labelCls } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { query } from "@/lib/db";
import { BUYER_PROJECT_RELATIONS, buyerProjects, getBuyer } from "@/lib/crm/buyers";
import { assignableStaff, listLeads } from "@/lib/crm/leads";
import { formatDay, formatIst, optionLabel } from "@/lib/crm/options";
import { STAGE_LABEL, isStage, sourceLabel } from "@/lib/crm/pipeline";
import { canManageCrm, isAdmin, leadScope } from "@/lib/crm/scope";
import { archiveBuyerAction, linkProjectAction, updateBuyerAction } from "../actions";

export const dynamic = "force-dynamic";

const HISTORY_KINDS: Record<string, string> = {
  created: "Lead created", stage: "Stage change", contact: "Contact", note: "Note", follow_up: "Follow-up scheduled", follow_up_done: "Follow-up closed",
  visit: "Site visit scheduled", visit_update: "Site visit update", offer: "Negotiation", closing: "Closing update", document: "Document update", assigned: "Assignment",
};

function waNumber(phone: string) {
  const d = phone.replace(/\D/g, "");
  return d.length === 10 ? `91${d}` : d;
}

/** Buyer profile (spec §5.1): details, projects, leads and the full interaction history across their leads. */
export default async function BuyerPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireRole("agent");
  const { id: raw } = await params;
  const id = /^\d{1,15}$/.test(raw) ? Number(raw) : 0;
  const buyer = await getBuyer(me, id);
  if (!buyer) notFound();
  const manage = canManageCrm(me);
  const s = leadScope(me);
  const [projects, leads, history, staff] = await Promise.all([
    buyerProjects(id),
    listLeads(me, { segment: "all", where: { sql: "e.buyer_id = ?", params: [id] }, sort: "received", dir: "desc", limit: 100, offset: 0 }),
    query<{ id: number; enquiry_id: number; kind: string; payload_json: string | null; created_at: string; actor: string | null }>(
      `SELECT ev.id, ev.enquiry_id, ev.kind, ev.payload_json, ev.created_at, COALESCE(u.full_name, u.email, u.phone) actor
         FROM enquiry_events ev JOIN enquiries e ON e.id = ev.enquiry_id LEFT JOIN users u ON u.id = ev.actor_id
        WHERE e.buyer_id = ? AND ${s.sql} AND ev.kind IN (${Object.keys(HISTORY_KINDS).map(() => "?").join(",")})
        ORDER BY ev.created_at DESC, ev.id DESC LIMIT 150`,
      [id, ...s.params, ...Object.keys(HISTORY_KINDS)],
    ),
    manage ? assignableStaff() : Promise.resolve([]),
  ]);
  const detail = (kind: string, json: string | null): string => {
    let p: Record<string, unknown> = {};
    try {
      p = json ? (JSON.parse(json) as Record<string, unknown>) : {};
    } catch {
      p = {};
    }
    const v = (k: string) => (p[k] == null ? "" : String(p[k]));
    switch (kind) {
      case "stage": return `${isStage(p.from) ? STAGE_LABEL[p.from] : v("from")} → ${isStage(p.to) ? STAGE_LABEL[p.to] : v("to")}`;
      case "contact": return `${optionLabel(v("method"))}: ${optionLabel(v("outcome"))}${p.text ? ` · ${v("text")}` : ""}`;
      case "follow_up": return `${optionLabel(v("type"))} due ${formatIst(v("due"))}${p.text ? ` · ${v("text")}` : ""}`;
      case "follow_up_done": return `${optionLabel(v("status"))}${p.text ? ` · ${v("text")}` : ""}`;
      case "visit": return `For ${formatIst(v("at"))}`;
      case "visit_update": return `${optionLabel(v("status"))}${p.text ? ` · ${v("text")}` : ""}`;
      case "offer": return `${optionLabel(v("status"))}${p.text ? ` · ${v("text")}` : ""}`;
      case "document": return `${v("doc")}: ${optionLabel(v("status"))}`;
      case "note": return v("text");
      default: return "";
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        back={{ href: "/admin/buyers", label: "All buyers" }}
        title={buyer.full_name}
        description={<>Buyer #{buyer.id} · {sourceLabel(buyer.lead_source)} · added {formatDay(buyer.created_at)}{buyer.assignee ? ` · agent: ${buyer.assignee}` : ""}</>}
        actions={manage ? <Link href={`/admin/leads/new?buyer=${buyer.id}`} className={btn({ variant: "primary" })}><Plus size={20} aria-hidden />New lead</Link> : undefined}
      >
        <div className="mt-3 flex flex-wrap gap-2">
          {buyer.phone && <a href={`tel:${buyer.phone}`} className={btn({ variant: "secondary", size: "sm" })}><Phone size={16} aria-hidden /><span className="tabular-nums">{buyer.phone}</span></a>}
          {(buyer.whatsapp ?? buyer.phone) && (
            <a href={`https://wa.me/${waNumber((buyer.whatsapp ?? buyer.phone)!)}`} target="_blank" rel="noopener noreferrer" className={btn({ variant: "secondary", size: "sm" })}>
              <WhatsappLogo size={16} aria-hidden />WhatsApp<span className="sr-only">(opens in a new tab)</span>
            </a>
          )}
          {buyer.email && <a href={`mailto:${buyer.email}`} className={btn({ variant: "secondary", size: "sm" })}><Envelope size={16} aria-hidden /><span className="truncate">{buyer.email}</span></a>}
        </div>
      </PageHeader>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-6">
          <SectionCard id="leads" title={`Leads (${leads.total})`} description="Every enquiry or hand-made lead for this buyer, with its current stage.">
            {leads.rows.length === 0 ? (
              <p className="text-sm text-ink-3">No leads yet.</p>
            ) : (
              <div className={tableWrapCls}>
                <table className={tableCls}>
                  <caption className="sr-only">Leads of this buyer</caption>
                  <thead><tr><th scope="col" className={thCls}>Lead</th><th scope="col" className={thCls}>Project</th><th scope="col" className={thCls}>Stage</th><th scope="col" className={thCls}>Agent</th><th scope="col" className={thCls}>Received</th></tr></thead>
                  <tbody className={tbodyCls}>
                    {leads.rows.map((l) => (
                      <tr key={l.id}>
                        <td className={tdCls}><Link href={`/admin/leads/${l.id}`} className="font-medium text-accent underline">#{l.id} {capitalize(l.enquiry_type)}</Link></td>
                        <td className={`${tdCls} text-ink-2`}>{l.project_name ?? "General"}</td>
                        <td className={tdCls}><div className="flex flex-wrap gap-1"><StageBadge stage={l.stage} spam={l.status === "spam"} /><PriorityBadge priority={l.priority} /></div></td>
                        <td className={`${tdCls} text-ink-2`}>{l.assignee ?? "Unassigned"}</td>
                        <td className={`${tdCls} whitespace-nowrap text-ink-2`}>{formatDay(l.created_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </SectionCard>

          <SectionCard id="history" title="Interaction history" description="Contacts, follow-ups, site visits, negotiations and closing updates across all of this buyer's leads.">
            {history.length === 0 ? (
              <p className="text-sm text-ink-3">No activity yet.</p>
            ) : (
              <ol className="space-y-2 text-sm">
                {history.map((h) => (
                  <li key={h.id} className="rounded-md border border-line px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-ink">{HISTORY_KINDS[h.kind] ?? h.kind}</span>
                      <Link href={`/admin/leads/${h.enquiry_id}`} className="text-xs text-accent underline">Lead #{h.enquiry_id}</Link>
                      <span className="text-xs text-ink-3">{formatIst(h.created_at)}{h.actor ? ` · ${h.actor}` : ""}</span>
                    </div>
                    {detail(h.kind, h.payload_json) && <p className="wrap-anywhere mt-0.5 text-ink-2">{detail(h.kind, h.payload_json)}</p>}
                  </li>
                ))}
              </ol>
            )}
          </SectionCard>
        </div>

        <aside className="space-y-4" aria-label="Buyer details">
          <section className={`${cardCls} p-4`} aria-labelledby="buyer-edit">
            <h2 id="buyer-edit" className="font-display text-base font-semibold text-ink">Buyer details</h2>
            <ActionForm action={updateBuyerAction} hidden={{ id: buyer.id }} submitLabel="Save buyer" pendingLabel="Saving…" className="mt-3" label="Edit buyer" icon={<FloppyDisk size={16} aria-hidden />}>
              <BuyerFields buyer={buyer} staff={staff} canAssign={manage} />
            </ActionForm>
          </section>

          <section className={`${cardCls} space-y-3 p-4`} aria-labelledby="buyer-projects">
            <h2 id="buyer-projects" className="font-display text-base font-semibold text-ink">Projects</h2>
            {projects.length === 0 ? <p className="text-sm text-ink-3">No projects linked yet.</p> : (
              <ul className="divide-y divide-line text-sm">
                {projects.map((p) => (
                  <li key={p.project_id} className="flex items-center justify-between gap-2 py-2">
                    <Link href={`/projects/${p.slug}`} className="text-accent underline">{p.name}</Link>
                    <Badge tone={p.relation === "booked" ? "verified" : p.relation === "visited" ? "info" : "neutral"}>{capitalize(p.relation)}</Badge>
                  </li>
                ))}
              </ul>
            )}
            <ActionForm action={linkProjectAction} hidden={{ id: buyer.id }} submitLabel="Link project" pendingLabel="Linking…" variant="secondary" resetOnSuccess label="Link a project">
              <div>
                <label htmlFor="bp-project" className={labelCls}>Project</label>
                <input id="bp-project" name="project" maxLength={300} className={`${inputCls} mt-1`} aria-describedby="bp-project-hint" />
                <p id="bp-project-hint" className="mt-1 text-xs text-ink-3">Slug, project page link or MahaRERA number.</p>
              </div>
              <div>
                <label htmlFor="bp-rel" className={labelCls}>Relation</label>
                <select id="bp-rel" name="relation" defaultValue="preferred" className={`${inputCls} mt-1`}>
                  {BUYER_PROJECT_RELATIONS.map((r) => <option key={r} value={r}>{capitalize(r)}</option>)}
                </select>
              </div>
            </ActionForm>
          </section>

          {isAdmin(me) && (
            <section className={`${cardCls} p-4`} aria-labelledby="buyer-archive">
              <h2 id="buyer-archive" className="font-display text-base font-semibold text-ink">Archive</h2>
              <p className="mt-1 text-sm text-ink-2">Hides the buyer from lists. Their leads and history are kept. A new enquiry from the same number brings them back.</p>
              <ActionForm action={archiveBuyerAction} hidden={{ id: buyer.id }} submitLabel="Archive buyer" pendingLabel="Archiving…" variant="danger" className="mt-3"
                confirm="Archive this buyer? Their leads and history are kept." label="Archive buyer" icon={<Archive size={16} aria-hidden />} />
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
