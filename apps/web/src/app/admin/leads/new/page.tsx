import { notFound } from "next/navigation";
import { PageHeader, capitalize } from "@/components/admin/Page";
import { RequiredNote } from "@/components/admin/Field";
import { ActionForm } from "@/components/crm/ActionForm";
import { Plus } from "@/components/icons";
import { cardCls, inputCls, labelCls } from "@/components/ui";
import { requireRole } from "@/lib/authz";
import { getBuyer } from "@/lib/crm/buyers";
import { assignableStaff } from "@/lib/crm/leads";
import { optionLabel } from "@/lib/crm/options";
import { LEAD_SOURCES, PRIORITIES, sourceLabel } from "@/lib/crm/pipeline";
import { canManageCrm } from "@/lib/crm/scope";
import { BUDGET_BANDS, ENQUIRY_TYPES } from "@/lib/enquiry-schema";
import { createLeadAction } from "../actions";

export const dynamic = "force-dynamic";

const field = `${inputCls} mt-1`;

/** New lead by hand (walk-in, phone call, referral…). Editors and admins. `?buyer=<id>` pre-selects a buyer. */
export default async function NewLeadPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await requireRole("agent");
  if (!canManageCrm(me)) notFound();
  const sp = await searchParams;
  const rawBuyer = Array.isArray(sp.buyer) ? sp.buyer[0] : sp.buyer;
  const buyer = rawBuyer && /^\d{1,15}$/.test(rawBuyer) ? await getBuyer(me, Number(rawBuyer)) : null;
  const staff = await assignableStaff();

  return (
    <div className="space-y-6">
      <PageHeader
        back={buyer ? { href: `/admin/buyers/${buyer.id}`, label: buyer.full_name } : { href: "/admin/leads", label: "All leads" }}
        title="New lead"
        description="Record a lead that did not come through the website. Only record people who asked to be contacted."
      />
      <div className={`${cardCls} max-w-3xl p-4 md:p-6`}>
        <ActionForm action={createLeadAction} submitLabel="Create lead" pendingLabel="Creating…" size="md" label="New lead" icon={<Plus size={16} aria-hidden />}
          hidden={buyer ? { buyerId: buyer.id } : undefined}>
          <RequiredNote />
          {buyer ? (
            <p className="text-sm text-ink-2">Buyer: <strong className="text-ink">{buyer.full_name}</strong> (#{buyer.id})</p>
          ) : (
            <fieldset className="grid gap-3 sm:grid-cols-3">
              <legend className="mb-2 text-sm font-semibold text-ink">Buyer</legend>
              <div>
                <label htmlFor="nl-name" className={labelCls}>Full name <span aria-hidden className="text-danger">*</span></label>
                <input id="nl-name" name="name" required maxLength={200} autoComplete="off" className={field} />
              </div>
              <div>
                <label htmlFor="nl-phone" className={labelCls}>Mobile</label>
                <input id="nl-phone" name="phone" type="tel" inputMode="tel" maxLength={20} autoComplete="off" className={field} aria-describedby="nl-phone-hint" />
                <p id="nl-phone-hint" className="mt-1 text-xs text-ink-3">An existing buyer with this number is reused.</p>
              </div>
              <div>
                <label htmlFor="nl-email" className={labelCls}>Email</label>
                <input id="nl-email" name="email" type="email" maxLength={254} autoComplete="off" className={field} />
              </div>
            </fieldset>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="nl-project" className={labelCls}>Project</label>
              <input id="nl-project" name="project" maxLength={300} className={field} aria-describedby="nl-project-hint" />
              <p id="nl-project-hint" className="mt-1 text-xs text-ink-3">Optional. Project slug, project page link or MahaRERA number.</p>
            </div>
            <div>
              <label htmlFor="nl-type" className={labelCls}>Enquiry type</label>
              <select id="nl-type" name="enquiryType" defaultValue="general" className={field}>
                {ENQUIRY_TYPES.map((t) => <option key={t} value={t}>{capitalize(t)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="nl-source" className={labelCls}>Lead source</label>
              <select id="nl-source" name="source" defaultValue="walk_in" className={field}>
                {LEAD_SOURCES.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="nl-priority" className={labelCls}>Priority</label>
              <select id="nl-priority" name="priority" defaultValue="normal" className={field}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{optionLabel(p)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="nl-budget" className={labelCls}>Budget</label>
              <select id="nl-budget" name="budgetBand" defaultValue={buyer?.budget_band ?? ""} className={field}>
                <option value="">Not given</option>
                {BUDGET_BANDS.map((b) => <option key={b} value={b}>{b}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="nl-assignee" className={labelCls}>Assign to</label>
              <select id="nl-assignee" name="assignedTo" defaultValue={buyer?.assigned_to ?? ""} className={field}>
                <option value="">Unassigned</option>
                {staff.map((s) => <option key={s.id} value={s.id}>{s.label}{s.role === "admin" ? " (admin)" : ""}</option>)}
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="nl-message" className={labelCls}>Requirement / message</label>
            <textarea id="nl-message" name="message" rows={3} maxLength={1000} className={field} />
          </div>
        </ActionForm>
      </div>
    </div>
  );
}
