"use client";

import { useActionState } from "react";
import { Field, FormMessage, RequiredNote, hintId } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Check, Plus, X } from "@/components/icons";
import { inputCls } from "@/components/ui";
import { addManualLegalAction, reviewLegalAction, type LegalState } from "./actions";

export function LegalReview({ id, label }: { id: number; label: string }) {
  const [state, action] = useActionState<LegalState, FormData>(reviewLegalAction, {});
  const nid = `legal-note-${id}`;
  if (state.ok) return <FormMessage ok message={state.message} />;
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <Field id={nid} label="Reviewer note (required to reject)">
        <input id={nid} name="note" maxLength={1000} className={inputCls} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton size="sm" name="decision" value="approve" pendingLabel="Saving…" icon={<Check size={16} aria-hidden />}
          confirm={`Approve: this record concerns ${label}? Open the source and compare the name (and CIN if shown) first.`}>
          Approve
        </SubmitButton>
        <SubmitButton size="sm" variant="secondary" name="decision" value="reject" pendingLabel="Saving…" icon={<X size={16} aria-hidden />}>
          Reject
        </SubmitButton>
      </div>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function ManualLegalForm({ target, targetLabel, forums }: { target: string; targetLabel: string; forums: { value: string; label: string }[] }) {
  const [state, action] = useActionState<LegalState, FormData>(addManualLegalAction, {});
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="target" value={target} />
      <p className="text-sm text-ink">Recording a case for <strong>{targetLabel}</strong></p>
      <RequiredNote />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="lg-forum" label="Forum" required>
          <select id="lg-forum" name="forum" required defaultValue="" className={inputCls}>
            <option value="" disabled>Choose…</option>
            {forums.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
          </select>
        </Field>
        <Field id="lg-case" label="Case number" required hint="Exactly as printed on the official record.">
          <input id="lg-case" name="caseNo" required maxLength={120} aria-describedby={hintId("lg-case")} className={inputCls} />
        </Field>
        <Field id="lg-type" label="Case type" hint="e.g. Complaint u/s 31, Appeal, Writ petition, Consumer complaint.">
          <input id="lg-type" name="caseType" maxLength={160} aria-describedby={hintId("lg-type")} className={inputCls} />
        </Field>
        <Field id="lg-status" label="Status" hint="As the source states it: Pending, Disposed, Order passed…">
          <input id="lg-status" name="status" maxLength={120} aria-describedby={hintId("lg-status")} className={inputCls} />
        </Field>
        <Field id="lg-filed" label="Filing date" hint="YYYY-MM-DD or DD/MM/YYYY">
          <input id="lg-filed" name="filingDate" maxLength={10} aria-describedby={hintId("lg-filed")} className={inputCls} />
        </Field>
        <Field id="lg-order" label="Order / judgment date">
          <input id="lg-order" name="orderDate" maxLength={10} className={inputCls} />
        </Field>
        <Field id="lg-next" label="Next hearing date">
          <input id="lg-next" name="nextDate" maxLength={10} className={inputCls} />
        </Field>
        <Field id="lg-url" label="Source URL" required hint="The official case-status page or order PDF you looked at.">
          <input id="lg-url" name="sourceUrl" type="url" required maxLength={1000} aria-describedby={hintId("lg-url")} className={inputCls} />
        </Field>
      </div>
      <Field id="lg-summary" label="Short neutral summary" required
        hint="10–600 characters. State only what the record says (who filed, what relief, what was ordered). No opinions or allegations beyond the record.">
        <textarea id="lg-summary" name="summary" required minLength={10} maxLength={600} rows={3} aria-describedby={hintId("lg-summary")} className={inputCls} />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" icon={<Plus size={16} aria-hidden />}>Save case</SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}
