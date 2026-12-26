/**
 * Buyer form fields (server-rendered; wrapped in an ActionForm by the buyer pages). Field names match
 * lib/crm/buyers.ts parseBuyerForm. Collects only what the spec lists (§5.1) and nothing more sensitive.
 */
import { inputCls, labelCls } from "@/components/ui";
import { FUNDING_PREFERENCES, PROPERTY_TYPES, PURCHASE_PURPOSES, optionLabel } from "@/lib/crm/options";
import { LEAD_SOURCES, sourceLabel } from "@/lib/crm/pipeline";
import { BUDGET_BANDS } from "@/lib/enquiry-schema";
import type { BuyerDetail } from "@/lib/crm/buyers";

const field = `${inputCls} mt-1`;

export function BuyerFields({ buyer, staff, canAssign }: { buyer?: BuyerDetail | null; staff: { id: number; label: string; role: string }[]; canAssign: boolean }) {
  const b = buyer ?? null;
  const assignOptions = staff.map((s) => ({ id: s.id, label: `${s.label}${s.role === "admin" ? " (admin)" : ""}` }));
  if (b?.assigned_to != null && !assignOptions.some((s) => s.id === Number(b.assigned_to))) {
    assignOptions.unshift({ id: Number(b.assigned_to), label: `${b.assignee ?? `User ${b.assigned_to}`} (not assignable)` });
  }
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="b-name" className={labelCls}>Full name <span aria-hidden className="text-danger">*</span></label>
          <input id="b-name" name="fullName" required maxLength={200} defaultValue={b?.full_name} autoComplete="off" className={field} />
        </div>
        <div>
          <label htmlFor="b-phone" className={labelCls}>Mobile number</label>
          <input id="b-phone" name="phone" type="tel" inputMode="tel" maxLength={20} defaultValue={b?.phone ?? ""} autoComplete="off" className={field} aria-describedby="b-phone-hint" />
          <p id="b-phone-hint" className="mt-1 text-xs text-ink-3">Unique per buyer. A phone number or an email is required.</p>
        </div>
        <div>
          <label htmlFor="b-email" className={labelCls}>Email</label>
          <input id="b-email" name="email" type="email" maxLength={254} defaultValue={b?.email ?? ""} autoComplete="off" className={field} />
        </div>
        <div>
          <label htmlFor="b-wa" className={labelCls}>WhatsApp number</label>
          <input id="b-wa" name="whatsapp" type="tel" inputMode="tel" maxLength={20} defaultValue={b?.whatsapp ?? ""} autoComplete="off" className={field} aria-describedby="b-wa-hint" />
          <p id="b-wa-hint" className="mt-1 text-xs text-ink-3">Only if different from the mobile number.</p>
        </div>
        <div>
          <label htmlFor="b-location" className={labelCls}>Preferred location</label>
          <input id="b-location" name="preferredLocation" maxLength={200} defaultValue={b?.preferred_location ?? ""} className={field} placeholder="e.g. Thane West, Powai" />
        </div>
        <div>
          <label htmlFor="b-type" className={labelCls}>Preferred property type</label>
          <select id="b-type" name="preferredPropertyType" defaultValue={b?.preferred_property_type ?? ""} className={field}>
            <option value="">Not given</option>
            {PROPERTY_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="b-budget" className={labelCls}>Budget range</label>
          <select id="b-budget" name="budgetBand" defaultValue={b?.budget_band ?? ""} className={field}>
            <option value="">Not given</option>
            {BUDGET_BANDS.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="b-purpose" className={labelCls}>Purchase purpose</label>
          <select id="b-purpose" name="purchasePurpose" defaultValue={b?.purchase_purpose ?? ""} className={field}>
            <option value="">Not given</option>
            {PURCHASE_PURPOSES.map((t) => <option key={t} value={t}>{optionLabel(t)}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="b-funding" className={labelCls}>Funding preference</label>
          <select id="b-funding" name="fundingPreference" defaultValue={b?.funding_preference ?? ""} className={field}>
            <option value="">Not given</option>
            {FUNDING_PREFERENCES.map((t) => <option key={t} value={t}>{optionLabel(t)}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="b-source" className={labelCls}>Lead source</label>
          <select id="b-source" name="leadSource" defaultValue={b?.lead_source ?? "walk_in"} className={field}>
            {LEAD_SOURCES.map((s) => <option key={s} value={s}>{sourceLabel(s)}</option>)}
          </select>
        </div>
        {canAssign && (
          <div>
            <label htmlFor="b-assignee" className={labelCls}>Assigned sales agent</label>
            <select id="b-assignee" name="assignedTo" defaultValue={b?.assigned_to ?? ""} className={field}>
              <option value="">Unassigned</option>
              {assignOptions.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
            </select>
          </div>
        )}
      </div>
      <div>
        <label htmlFor="b-notes" className={labelCls}>Notes</label>
        <textarea id="b-notes" name="notes" rows={3} maxLength={4000} defaultValue={b?.notes ?? ""} className={field} aria-describedby="b-notes-hint" />
        <p id="b-notes-hint" className="mt-1 text-xs text-ink-3">No ID numbers, bank details or other sensitive personal data.</p>
      </div>
    </div>
  );
}
