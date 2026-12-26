"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { FormMessage } from "@/components/admin/Field";
import { CircleNotch } from "@/components/icons";
import { btn, type BtnSize, type BtnVariant } from "@/components/ui";
import { useActionToast } from "@/lib/toast";

export type CrmFormState = { ok?: boolean; message?: string; fieldErrors?: Record<string, string> };
export type CrmFormAction = (prev: CrmFormState, form: FormData) => Promise<CrmFormState>;

/**
 * A server-action form for CRM pages: server-rendered fields go in `children`, the result is announced in a polite
 * live region next to the submit button, and field errors are listed above it.
 *
 * The action is dispatched from onSubmit (not the form `action` prop) so React does not auto-reset the fields: what
 * the user typed survives a validation error. With `resetOnSuccess` the form is cleared after a successful save.
 * `confirm` asks before submitting (important or destructive actions).
 */
export function ActionForm({
  action, children, submitLabel, pendingLabel, icon, confirm, variant = "primary", size = "sm", resetOnSuccess = false, className = "", label, hidden,
}: {
  action: CrmFormAction;
  children?: ReactNode;
  submitLabel: string;
  pendingLabel: string;
  icon?: ReactNode;
  confirm?: string;
  variant?: BtnVariant;
  size?: BtnSize;
  resetOnSuccess?: boolean;
  className?: string;
  /** Accessible name of the form. */
  label?: string;
  /** Hidden inputs (name -> value). */
  hidden?: Record<string, string | number>;
}) {
  const [state, dispatch, pending] = useActionState(action, {});
  useActionToast(state.fieldErrors ? { ok: false, message: "Please fix the highlighted fields." } : state, `${submitLabel}: done`);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess]);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return;
    if (confirm && !window.confirm(confirm)) return;
    const data = new FormData(e.currentTarget);
    startTransition(() => dispatch(data));
  };
  const errors = state.fieldErrors ?? {};
  const hasErrors = Object.keys(errors).length > 0;
  return (
    <form ref={ref} onSubmit={onSubmit} aria-label={label} aria-busy={pending || undefined} className={`space-y-3 ${className}`}>
      {Object.entries(hidden ?? {}).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {children}
      {hasErrors && (
        <ul className="space-y-0.5 text-sm text-danger" role="alert">
          {Object.entries(errors).map(([k, m]) => <li key={k}>{m}</li>)}
        </ul>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FormMessage ok={state.ok} message={hasErrors ? null : state.message} />
        <button type="submit" disabled={pending} className={btn({ variant, size, className: "ml-auto" })}>
          {pending ? <CircleNotch size={16} aria-hidden className="animate-spin" /> : icon}
          {pending ? pendingLabel : submitLabel}
        </button>
      </div>
    </form>
  );
}
