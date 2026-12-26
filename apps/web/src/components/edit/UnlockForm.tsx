"use client";

import Link from "next/link";
import { useActionState, useEffect, useRef } from "react";
import { MpinInput } from "@/components/auth/MpinInput";
import { btn } from "@/components/ui";
import { unlockAction, type UnlockState } from "@/app/unlock/actions";

/** MPIN confirmation before editing (lib/edit-unlock). On success the server redirects to `next`. */
export function UnlockForm({ next, idPrefix = "unlock", autoFocus = true }: { next: string; idPrefix?: string; autoFocus?: boolean }) {
  const [state, action, pending] = useActionState<UnlockState, FormData>(unlockAction, {});
  const pinRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus || state.error) pinRef.current?.focus();
  }, [autoFocus, state]);
  return (
    <form action={action} className="space-y-4" data-unlock-form>
      <input type="hidden" name="next" value={next} />
      <MpinInput ref={pinRef} id={`${idPrefix}-mpin`} name="mpin" label="Your MPIN" autoComplete="current-password" error={state.error} />
      {state.noMpin && (
        <p className="text-sm"><Link href="/account/security" className="font-medium text-accent underline">Set your MPIN</Link></p>
      )}
      <button type="submit" disabled={pending} aria-busy={pending || undefined} className={btn({ variant: "primary", className: "w-full" })}>
        {pending ? "Checking…" : "Confirm and edit"}
      </button>
    </form>
  );
}
