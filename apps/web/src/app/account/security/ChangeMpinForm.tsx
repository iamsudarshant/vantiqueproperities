"use client";

import { useActionState, useEffect, useRef } from "react";
import { MpinInput } from "@/components/auth/MpinInput";
import { CheckCircle, FloppyDisk } from "@/components/icons";
import { Spinner } from "@/components/project/Spinner";
import { btn } from "@/components/ui";
import { changeMpinAction, type ChangeMpinState } from "./actions";

export function ChangeMpinForm() {
  const [s, action, pending] = useActionState<ChangeMpinState, FormData>(changeMpinAction, {});
  const curRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (s.ok) statusRef.current?.focus();
    else if (s.field) ({ current: curRef, next: nextRef, confirm: confirmRef })[s.field].current?.focus();
  }, [s]);

  const err = (f: NonNullable<ChangeMpinState["field"]>) => (!s.ok && s.field === f ? s.message : undefined);

  return (
    <form action={action} className="space-y-4" noValidate>
      <div ref={statusRef} tabIndex={-1} role="status" aria-live="polite" className="outline-none">
        {s.ok && (
          <p className="flex items-start gap-2 rounded-md bg-verified-soft px-3 py-2 text-sm text-verified">
            <CheckCircle size={20} weight="fill" className="shrink-0" aria-hidden />
            {s.message}
          </p>
        )}
        {!s.ok && s.message && !s.field && <p className="text-sm text-danger">{s.message}</p>}
      </div>
      <MpinInput ref={curRef} id="mpin-current" name="current" label="Current MPIN" autoComplete="current-password" error={err("current")} />
      <MpinInput
        ref={nextRef}
        id="mpin-next"
        name="next"
        label="New MPIN"
        autoComplete="new-password"
        error={err("next")}
        hint="6 digits. Not all the same digit, not a sequence like 123456 or 654321, and not your current MPIN."
      />
      <MpinInput ref={confirmRef} id="mpin-confirm" name="confirm" label="Confirm new MPIN" autoComplete="new-password" error={err("confirm")} />
      <button type="submit" disabled={pending} aria-busy={pending || undefined} className={btn({ variant: "primary" })}>
        {pending ? <Spinner size={20} /> : <FloppyDisk size={20} aria-hidden />}
        {pending ? "Saving…" : "Change MPIN"}
      </button>
    </form>
  );
}
