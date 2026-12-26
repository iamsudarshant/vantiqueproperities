"use client";

import { useActionState, useState } from "react";
import { ArrowCounterClockwise, LockSimple, LockSimpleOpen, Warning } from "@phosphor-icons/react";
import { FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { btn } from "@/components/ui";
import { accessRuleAction, type AccessFormState } from "@/app/admin/public-access/actions";

/**
 * Public / Locked / reset buttons for one public-access item (Admin → Public access, and the per-project panel).
 * Making a sensitive item public needs a second, explicit confirmation (the action re-checks it).
 */
export function PublicAccessControls({
  scope, itemKey, label, isPublic, hasRule, sensitive, resetLabel,
}: { scope: "global" | number; itemKey: string; label: string; isPublic: boolean; hasRule: boolean; sensitive?: boolean; resetLabel: string }) {
  const [state, action] = useActionState<AccessFormState, FormData>(accessRuleAction, {});
  const [confirming, setConfirming] = useState(false);
  return (
    <form action={action} className="flex flex-col items-start gap-1.5 sm:items-end" data-access-controls={itemKey}>
      <input type="hidden" name="key" value={itemKey} />
      <input type="hidden" name="scope" value={String(scope)} />
      <div className="flex flex-wrap items-center gap-2">
        {isPublic ? (
          <SubmitButton name="value" value="locked" variant="secondary" size="sm" pendingLabel="Saving…" icon={<LockSimple size={16} aria-hidden />}>
            Lock<span className="sr-only"> {label}</span>
          </SubmitButton>
        ) : sensitive && !confirming ? (
          <button type="button" className={btn({ variant: "secondary", size: "sm" })} onClick={() => setConfirming(true)}>
            <LockSimpleOpen size={16} aria-hidden />
            Make public…<span className="sr-only"> {label}</span>
          </button>
        ) : !sensitive ? (
          <SubmitButton name="value" value="public" variant="secondary" size="sm" pendingLabel="Saving…" icon={<LockSimpleOpen size={16} aria-hidden />}>
            Make public<span className="sr-only"> {label}</span>
          </SubmitButton>
        ) : null}
        {hasRule && (
          <SubmitButton name="value" value="reset" variant="ghost" size="sm" pendingLabel="Saving…" icon={<ArrowCounterClockwise size={16} aria-hidden />}>
            {resetLabel}<span className="sr-only"> for {label}</span>
          </SubmitButton>
        )}
      </div>
      {confirming && !isPublic && (
        <div role="group" aria-label={`Confirm making ${label} public`} className="w-full max-w-sm rounded-md border border-indicative/40 bg-indicative-soft p-3 text-sm text-indicative-strong" data-confirm-public>
          <p className="flex items-start gap-1.5">
            <Warning size={16} weight="fill" aria-hidden className="mt-0.5 shrink-0" />
            <span>“{label}” is sensitive. Anyone, including search engines, will be able to read it. Make it public?</span>
          </p>
          <input type="hidden" name="confirmed" value="1" />
          <div className="mt-2 flex flex-wrap gap-2">
            <SubmitButton name="value" value="public" size="sm" pendingLabel="Saving…">Yes, make public</SubmitButton>
            <button type="button" className={btn({ variant: "ghost", size: "sm" })} onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      )}
      <FormMessage ok={state.ok} message={state.message} className="sm:text-right" />
    </form>
  );
}
