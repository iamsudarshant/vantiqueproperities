"use client";

import { useActionState, type ReactNode } from "react";
import { Field, FormMessage, hintId } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { ArrowCounterClockwise, Check, Star, X } from "@/components/icons";
import { inputCls, type BtnVariant } from "@/components/ui";
import { approveCandidateAction, candidateAction, type FormState } from "./actions";

type Action = (s: FormState, f: FormData) => Promise<FormState>;

function ActionButton({
  action, fields, label, pendingLabel, variant = "secondary", icon, confirm,
}: {
  action: Action; fields: Record<string, string | number>; label: string; pendingLabel: string; variant?: BtnVariant; icon?: ReactNode; confirm?: string;
}) {
  const [state, formAction] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-1">
      {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <SubmitButton size="sm" variant={variant} pendingLabel={pendingLabel} icon={icon} confirm={confirm}>{label}</SubmitButton>
      <FormMessage ok={state.ok} message={state.message} className="max-w-xs" />
    </form>
  );
}

/** Approval: a note on the licence check / permission and an explicit confirmation (same rule as Admin → Assets). */
export function ApproveCandidateForm({ candidateId, defaultNote, what }: { candidateId: number; defaultNote: string; what: string }) {
  const [state, formAction] = useActionState(approveCandidateAction, {});
  const nid = `msc-note-${candidateId}`;
  const cid = `msc-confirm-${candidateId}`;
  if (state.ok) return <FormMessage ok message={state.message} />;
  return (
    <details className="group rounded-md border border-line bg-surface-2">
      <summary className="tap flex cursor-pointer list-none items-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold text-ink hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-accent">
        <Check size={16} aria-hidden className="text-verified" />
        Approve for display…
      </summary>
      <form action={formAction} className="space-y-2 border-t border-line p-3">
        <input type="hidden" name="candidateId" value={candidateId} />
        <Field id={nid} label="Licence or permission" required hint={`What allows us to republish ${what}? Check the source page before approving.`}>
          <textarea id={nid} name="note" required minLength={10} maxLength={500} rows={2} defaultValue={defaultNote} aria-describedby={hintId(nid)} className={inputCls} />
        </Field>
        <div className="flex items-start gap-2">
          <input id={cid} name="confirm" value="yes" type="checkbox" required className="mt-1 h-4 w-4 accent-[var(--accent)]" />
          <label htmlFor={cid} className="text-xs text-ink-2">
            I checked the source page: the image shows this project, and its licence or our permission allows republishing with the attribution shown.
          </label>
        </div>
        <SubmitButton size="sm" pendingLabel="Approving…" icon={<Check size={16} aria-hidden />}>Approve for display</SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </form>
    </details>
  );
}

export function CandidateActions({ candidateId, status, canCover }: { candidateId: number; status: string; canCover: boolean }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      {canCover && (
        <ActionButton action={candidateAction} fields={{ candidateId, op: "cover" }} label="Set as cover" pendingLabel="Saving…" icon={<Star size={16} aria-hidden />} />
      )}
      {(status === "pending" || status === "approved") && (
        <ActionButton action={candidateAction} fields={{ candidateId, op: "reject" }} label="Reject" pendingLabel="Rejecting…" icon={<X size={16} aria-hidden />}
          confirm="Reject this image? It will not be displayed, and later runs will not queue it again." />
      )}
      {(status === "approved" || status === "rejected") && (
        <ActionButton action={candidateAction} fields={{ candidateId, op: "reset" }} label="Back to pending" pendingLabel="Saving…" variant="ghost"
          icon={<ArrowCounterClockwise size={16} aria-hidden />} />
      )}
    </div>
  );
}
