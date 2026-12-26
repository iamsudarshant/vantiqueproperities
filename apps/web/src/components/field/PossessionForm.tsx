"use client";

import { useActionState } from "react";
import { Field, FormMessage, hintId } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { FloppyDisk, LockSimple } from "@/components/icons";
import { inputCls } from "@/components/ui";
import { possessionAction } from "@/app/admin/projects/field-actions";
import type { Possession } from "@/lib/field/possession";

/** Possession and soft-possession dates. Staff only (never on public pages). Clear a field to remove the date. */
export function PossessionForm({ projectId, value }: { projectId: number; value: Possession }) {
  const [s, action] = useActionState(possessionAction, {});
  return (
    <form action={action} className="space-y-4" data-possession>
      <p className="flex items-center gap-1.5 text-sm text-ink-2">
        <LockSimple size={16} aria-hidden /> Staff only. Visitors see the MahaRERA completion date instead.
      </p>
      <input type="hidden" name="projectId" value={projectId} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="pos-date" label="Possession date" hint="When buyers get formal possession, as told by the builder.">
          <input id="pos-date" name="possessionDate" type="date" min="2000-01-01" max="2100-12-31" defaultValue={value.possessionDate ?? ""} className={inputCls} aria-describedby={hintId("pos-date")} />
        </Field>
        <Field id="pos-soft" label="Soft possession date" hint="Early access for fit-outs or keys, before formal possession.">
          <input id="pos-soft" name="softPossessionDate" type="date" min="2000-01-01" max="2100-12-31" defaultValue={value.softPossessionDate ?? ""} className={inputCls} aria-describedby={hintId("pos-soft")} />
        </Field>
      </div>
      {value.updatedAt && <p className="text-xs text-ink-3">Last changed {value.updatedAt} UTC{value.updatedBy ? ` by ${value.updatedBy}` : ""}.</p>}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>Save dates</SubmitButton>
        <FormMessage ok={s.ok} message={s.message} />
      </div>
    </form>
  );
}
