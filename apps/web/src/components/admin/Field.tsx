/**
 * Server-safe form field wrapper: visible <label>, required marker, helper text.
 * The required marker sits OUTSIDE the <label> so the label text stays exact (E2E uses getByLabel("Source", { exact: true })).
 * Give the control `id={id}` and, when `hint` is set, `aria-describedby={hintId(id)}`.
 */
import type { ReactNode } from "react";
import { CheckCircle, WarningCircle } from "../icons";
import { labelCls } from "../ui";

export const hintId = (id: string) => `${id}-hint`;

export function Field({
  id,
  label,
  required,
  hint,
  className = "",
  children,
}: {
  id: string;
  label: ReactNode;
  required?: boolean;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={className}>
      <div className="flex items-baseline gap-1">
        <label htmlFor={id} className={labelCls}>{label}</label>
        {required && <RequiredMark />}
      </div>
      <div className="mt-1">{children}</div>
      {hint && <p id={hintId(id)} className="mt-1 text-xs text-ink-3">{hint}</p>}
    </div>
  );
}

export function RequiredMark() {
  return <span aria-hidden className="text-sm font-semibold text-danger">*</span>;
}

/** Legend explaining the asterisk; put once per form. */
export function RequiredNote() {
  return (
    <p className="text-xs text-ink-3">
      <span aria-hidden className="font-semibold text-danger">*</span> Required field
    </p>
  );
}

/**
 * Always-mounted polite live region for form feedback (success in green, errors in red; icon + text).
 * It must exist before the message changes, so render it unconditionally.
 */
export function FormMessage({ ok, message, className = "" }: { ok?: boolean; message?: string | null; className?: string }) {
  return (
    <div role="status" aria-live="polite" className={className}>
      {message && (
        <p className={`flex items-start gap-1.5 text-sm ${ok ? "text-verified" : "text-danger"}`}>
          {ok ? <CheckCircle size={16} weight="fill" aria-hidden className="mt-0.5 shrink-0" /> : <WarningCircle size={16} weight="fill" aria-hidden className="mt-0.5 shrink-0" />}
          <span>{message}</span>
        </p>
      )}
    </div>
  );
}
