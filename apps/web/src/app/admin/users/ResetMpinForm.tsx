"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { MpinInput } from "@/components/auth/MpinInput";
import { FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Key } from "@/components/icons";
import { btn } from "@/components/ui";
import type { RoleFormState } from "./UserRoleForm";

/** Admin sets a temporary MPIN for another user (they must change it at next sign-in). Collapsed by default. */
export function ResetMpinForm({
  userId, label, action,
}: {
  userId: number;
  label: string;
  action: (prev: RoleFormState, form: FormData) => Promise<RoleFormState>;
}) {
  const [open, setOpen] = useState(false);
  const [s, formAction] = useActionState(action, {});
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (s.ok) formRef.current?.reset();
  }, [s]);
  const fieldId = `reset-mpin-${userId}`;
  return (
    <div className="mt-2">
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className={btn({ variant: "ghost", size: "sm" })} aria-expanded={false}>
          <Key size={16} aria-hidden />
          Reset MPIN<span className="sr-only"> for {label}</span>
        </button>
      ) : (
        <form
          ref={formRef}
          action={formAction}
          className="space-y-2 rounded-md border border-line p-3"
          aria-label={`Reset MPIN for ${label}`}
        >
          <input type="hidden" name="userId" value={userId} />
          <MpinInput
            id={fieldId}
            name="tempMpin"
            label="Temporary MPIN"
            autoComplete="new-password"
            hint="Share it with the user privately. They must choose a new MPIN when they next sign in; they are signed out everywhere now."
            error={s.ok === false ? s.message : undefined}
          />
          <div className="flex flex-wrap gap-2">
            <SubmitButton variant="danger" size="sm" pendingLabel="Resetting…" confirm={`Reset the MPIN for ${label}? They will be signed out on every device.`}>
              Set temporary MPIN
            </SubmitButton>
            <button type="button" onClick={() => setOpen(false)} className={btn({ variant: "ghost", size: "sm" })}>Cancel</button>
          </div>
          {s.ok && <FormMessage ok message={s.message} />}
        </form>
      )}
    </div>
  );
}
