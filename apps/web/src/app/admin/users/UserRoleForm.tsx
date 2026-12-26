"use client";

import { useActionState, type FormEvent } from "react";
import { FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { capitalize } from "@/components/admin/Page";
import { FloppyDisk } from "@/components/icons";
import { inputCls } from "@/components/ui";

export type RoleFormState = { ok?: boolean; message?: string };

export function UserRoleForm({
  userId, label, role, active, roles, isSelf, action,
}: {
  userId: number;
  label: string;
  role: string;
  active: boolean;
  roles: readonly string[];
  isSelf: boolean;
  action: (prev: RoleFormState, form: FormData) => Promise<RoleFormState>;
}) {
  const [s, formAction] = useActionState(action, {});
  // Disabling an account signs it out everywhere: confirm first.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    const fd = new FormData(e.currentTarget);
    if (active && fd.get("active") === "0" && !window.confirm(`Disable ${label}? They will be signed out on every device.`)) e.preventDefault();
  };
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-1">
      <input type="hidden" name="userId" value={userId} />
      <div className="flex flex-wrap items-center gap-2">
        <select name="role" defaultValue={role} disabled={isSelf} className={`${inputCls} w-auto`} aria-label={`Role for ${label}`}>
          {roles.map((r) => <option key={r} value={r}>{capitalize(r)}</option>)}
        </select>
        <select name="active" defaultValue={active ? "1" : "0"} disabled={isSelf} className={`${inputCls} w-auto`} aria-label={`Status for ${label}`}>
          <option value="1">Active</option>
          <option value="0">Disabled</option>
        </select>
        {isSelf ? (
          <span className="text-xs text-ink-3">You can’t change your own role.</span>
        ) : (
          <SubmitButton variant="secondary" size="sm" pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>
            Save<span className="sr-only"> {label}</span>
          </SubmitButton>
        )}
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}
