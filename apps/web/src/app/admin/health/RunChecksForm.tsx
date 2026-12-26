"use client";

import { useActionState } from "react";
import { FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { ArrowsClockwise } from "@/components/icons";
import type { RunState } from "./actions";

export function RunChecksForm({ action }: { action: (prev: RunState, form: FormData) => Promise<RunState> }) {
  const [s, formAction] = useActionState(action, {});
  return (
    <form action={formAction} className="flex flex-col items-start gap-1 sm:items-end">
      <SubmitButton pendingLabel="Running checks (up to 40 s)…" icon={<ArrowsClockwise size={16} aria-hidden />}>
        Run checks now
      </SubmitButton>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}
