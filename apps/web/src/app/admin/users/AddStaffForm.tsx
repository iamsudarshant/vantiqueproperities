"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { MpinInput } from "@/components/auth/MpinInput";
import { Field, FormMessage, RequiredNote, hintId } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { UserPlus } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";

export type AddStaffState = {
  ok?: boolean; message?: string; field?: string; at?: number;
  /** What was typed, returned on an error so the form keeps it (React resets a form after its action runs). Never the MPIN. */
  values?: { fullName: string; email: string; phone: string; role: string };
};

/** Admin creates an agent / editor / admin account with a temporary MPIN. Collapsed until opened. */
export function AddStaffForm({ action, smtpReady }: { action: (prev: AddStaffState, form: FormData) => Promise<AddStaffState>; smtpReady: boolean }) {
  const [open, setOpen] = useState(false);
  const [s, formAction] = useActionState(action, {});
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (s.ok) formRef.current?.reset();
  }, [s]);
  const err = (f: string) => (s.ok === false && s.field === f ? s.message : undefined);
  const invalid = (f: string) => (err(f) ? { "aria-invalid": true as const } : {});

  return (
    <section aria-labelledby="add-staff-h" className="rounded-lg border border-line bg-surface p-4" data-add-staff>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="add-staff-h" className="font-semibold text-ink">Add a staff member</h2>
          <p className="text-sm text-ink-2">
            Creates a sign-in for an agent, editor or admin with a temporary MPIN. Share the MPIN privately; they choose their own at first sign-in.
          </p>
        </div>
        {!open && (
          <button type="button" className={btn({ variant: "primary", size: "sm" })} onClick={() => setOpen(true)} aria-expanded={false}>
            <UserPlus size={16} aria-hidden />
            Add staff member
          </button>
        )}
      </div>
      {open && (
        <form key={s.at ?? 0} ref={formRef} action={formAction} className="mt-4 space-y-4" aria-label="Add a staff member">
          <RequiredNote />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field id="staff-name" label="Full name" required>
              <input id="staff-name" name="fullName" defaultValue={s.values?.fullName} required maxLength={200} autoComplete="off" className={inputCls} {...invalid("fullName")} />
            </Field>
            <Field id="staff-role" label="Role" required>
              <select id="staff-role" name="role" defaultValue={s.values?.role ?? "agent"} className={inputCls} {...invalid("role")}>
                <option value="agent">Agent: own leads, field editing</option>
                <option value="editor">Editor: whole CRM, publishing, data review</option>
                <option value="admin">Admin: everything, including users</option>
              </select>
            </Field>
            <Field id="staff-email" label="Email" hint="They can sign in with this, or the mobile number. Give at least one.">
              <input id="staff-email" name="email" type="email" defaultValue={s.values?.email} maxLength={254} autoComplete="off" className={inputCls} aria-describedby={hintId("staff-email")} {...invalid("email")} />
            </Field>
            <Field id="staff-phone" label="Mobile number">
              <input id="staff-phone" name="phone" type="tel" defaultValue={s.values?.phone} inputMode="tel" maxLength={20} autoComplete="off" className={inputCls} {...invalid("phone")} />
            </Field>
          </div>
          <div className="max-w-xs">
            <MpinInput
              id="staff-mpin"
              name="tempMpin"
              label="Temporary MPIN (6 digits)"
              autoComplete="new-password"
              hint="Not 123456, 111111 or a repeating pattern."
              error={err("tempMpin")}
            />
          </div>
          {s.ok === false && s.field && s.field !== "tempMpin" && <FormMessage ok={false} message={s.message} />}
          {s.ok === false && !s.field && <FormMessage ok={false} message={s.message} />}
          {s.ok && <FormMessage ok message={s.message} />}
          {!smtpReady && (
            <p className="text-xs text-ink-3">Email is not set up yet, so no welcome email is sent. Tell them to sign in at /login with their email or mobile and the temporary MPIN.</p>
          )}
          <div className="flex flex-wrap gap-2">
            <SubmitButton pendingLabel="Creating…" icon={<UserPlus size={16} aria-hidden />}>Create account</SubmitButton>
            <button type="button" className={btn({ variant: "ghost" })} onClick={() => setOpen(false)}>Close</button>
          </div>
        </form>
      )}
    </section>
  );
}
