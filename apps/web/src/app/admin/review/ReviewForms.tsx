"use client";

import { useActionState } from "react";
import { Field, FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Check, X } from "@/components/icons";
import { inputCls } from "@/components/ui";
import { resolveConflictAction, reviewLitigationAction, type ReviewState } from "./actions";

export function LitigationReview({ litigationId, label }: { litigationId: number; label: string }) {
  const [state, action] = useActionState<ReviewState, FormData>(reviewLitigationAction, {});
  const nid = `lit-note-${litigationId}`;
  if (state.ok) return <FormMessage ok message={state.message} />;
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="litigationId" value={litigationId} />
      <Field id={nid} label="Reviewer note (required to reject)">
        <input id={nid} name="note" maxLength={1000} className={inputCls} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton size="sm" name="decision" value="accept" pendingLabel="Saving…" icon={<Check size={16} aria-hidden />}
          confirm={`Accept this case as concerning ${label}? Check the parties and the source link first.`}>
          Accept match
        </SubmitButton>
        <SubmitButton size="sm" variant="secondary" name="decision" value="reject" pendingLabel="Saving…" icon={<X size={16} aria-hidden />}>
          Reject
        </SubmitButton>
      </div>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

const OPTIONS: { value: string; label: string }[] = [
  { value: "maharera_wins", label: "MahaRERA wins (keep the registry value)" },
  { value: "accepted_b", label: "Other source is right (note required)" },
  { value: "dismissed", label: "Dismiss: not a real conflict (note required)" },
];

export function ConflictResolve({ conflictId, location }: { conflictId: number; location?: boolean }) {
  const [state, action] = useActionState<ReviewState, FormData>(resolveConflictAction, {});
  if (state.ok) return <FormMessage ok message={state.message} />;
  const rid = `cf-res-${conflictId}`, nid = `cf-note-${conflictId}`;
  return (
    <form action={action} className="grid gap-2 sm:grid-cols-[minmax(0,16rem)_minmax(0,1fr)_auto] sm:items-end">
      <input type="hidden" name="conflictId" value={conflictId} />
      <Field id={rid} label="Resolution">
        <select id={rid} name="resolution" defaultValue="maharera_wins" className={inputCls}>
          {OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {location && o.value === "maharera_wins" ? "Coordinates are wrong (filed district wins)" : location && o.value === "accepted_b" ? "Coordinates are right (note required)" : o.label}
            </option>
          ))}
        </select>
      </Field>
      <Field id={nid} label="Note">
        <input id={nid} name="note" maxLength={1000} className={inputCls} />
      </Field>
      <SubmitButton size="sm" pendingLabel="Saving…" icon={<Check size={16} aria-hidden />}>Resolve</SubmitButton>
      <FormMessage ok={state.ok} message={state.message} className="sm:col-span-3" />
    </form>
  );
}
