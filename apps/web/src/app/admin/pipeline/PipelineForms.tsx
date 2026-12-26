"use client";

import { useActionState } from "react";
import { Field, FormMessage, hintId } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { ArrowCounterClockwise, Check, FloppyDisk, ListChecks, Play } from "@/components/icons";
import { inputCls } from "@/components/ui";
import { acknowledgeStopAction, planPhaseAction, requeueFailedAction, runBatchAction, writeReportsAction } from "./actions";

export function PlanPhaseForm({ phase, name }: { phase: number; name: string }) {
  const [state, formAction] = useActionState(planPhaseAction, {});
  const id = (k: string) => `plan-${phase}-${k}`;
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="phase" value={phase} />
      {phase === 0 ? (
        <Field id={id("pilot")} label="Pilot size" hint="Projects in the pilot sample. Always includes P51800046272 plus a mix of statuses and types.">
          <input id={id("pilot")} name="pilot" type="number" inputMode="numeric" min={1} max={500} defaultValue={50} aria-describedby={hintId(id("pilot"))} className={`${inputCls} max-w-32`} />
        </Field>
      ) : (
        <>
          <Field id={id("ids")} label="RERA IDs (optional)" hint="One per line or comma-separated. Leave empty to plan the whole registry in priority order (active, extended, completed, lapsed/revoked).">
            <textarea id={id("ids")} name="reraIds" rows={2} placeholder="P51800046272" aria-describedby={hintId(id("ids"))} className={inputCls} />
          </Field>
          <Field id={id("limit")} label="Limit (optional)" hint="Plan at most this many projects.">
            <input id={id("limit")} name="limit" type="number" inputMode="numeric" min={1} max={100000} aria-describedby={hintId(id("limit"))} className={`${inputCls} max-w-40`} />
          </Field>
        </>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" variant="secondary" pendingLabel="Planning…" icon={<ListChecks size={16} aria-hidden />}
          confirm={`Plan phase ${phase} (${name})? Tasks already planned are kept unchanged; only new ones are added.`}>
          Plan phase {phase}
        </SubmitButton>
      </div>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function RunBatchForm({ phase, disabled }: { phase: number; disabled?: boolean }) {
  const [state, formAction] = useActionState(runBatchAction, {});
  return (
    <form action={formAction} className="space-y-1">
      <input type="hidden" name="phase" value={phase} />
      <SubmitButton size="sm" variant="primary" pendingLabel="Running (up to 60 s)…" icon={<Play size={16} aria-hidden />} disabled={disabled}
        confirm={`Run the next batch of phase ${phase}? Up to 25 adapter tasks or 60 seconds; manual-only and blocked sources are queued, never fetched.`}>
        Run next batch
      </SubmitButton>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function RequeueFailedForm({ phase, count }: { phase: number; count: number }) {
  const [state, formAction] = useActionState(requeueFailedAction, {});
  return (
    <form action={formAction} className="space-y-1">
      <input type="hidden" name="phase" value={phase} />
      <SubmitButton size="sm" variant="ghost" pendingLabel="Re-queuing…" icon={<ArrowCounterClockwise size={16} aria-hidden />}
        confirm={`Put ${count.toLocaleString("en-IN")} failed task(s) of phase ${phase} back in the queue? Their attempt count is reset.`}>
        Re-queue failed ({count.toLocaleString("en-IN")})
      </SubmitButton>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function AcknowledgeStopForm() {
  const [state, formAction] = useActionState(acknowledgeStopAction, {});
  return (
    <form action={formAction} className="space-y-3">
      <Field id="stop-note" label="Decision" required hint="What was checked or fixed, and why the run may continue. Saved with the batch.">
        <textarea id="stop-note" name="note" required minLength={5} maxLength={1000} rows={2} aria-describedby={hintId("stop-note")} className={inputCls} />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" variant="primary" pendingLabel="Saving…" icon={<Check size={16} aria-hidden />}
          confirm="Record this decision and allow runs to continue?">
          Record decision and resume
        </SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}

export function WriteReportsForm() {
  const [state, formAction] = useActionState(writeReportsAction, {});
  return (
    <form action={formAction} className="space-y-1">
      <SubmitButton size="md" variant="secondary" pendingLabel="Writing…" icon={<FloppyDisk size={16} aria-hidden />}>
        Write reports
      </SubmitButton>
      <FormMessage ok={state.ok} message={state.message} className="max-w-sm" />
    </form>
  );
}
