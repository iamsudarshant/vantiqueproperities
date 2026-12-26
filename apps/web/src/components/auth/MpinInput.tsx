"use client";

import { useState, type Ref } from "react";
import { Eye, EyeSlash } from "@/components/icons";
import { inputCls, labelCls } from "@/components/ui";

/**
 * 6-digit numeric PIN field with a visible label, a show/hide toggle and an error message directly below it.
 * Masked by default (type=password); digits only.
 */
export function MpinInput({
  id, name, label, autoComplete, error, hint, ref,
}: {
  id: string;
  name: string;
  label: string;
  autoComplete: "current-password" | "new-password";
  error?: string;
  hint?: string;
  ref?: Ref<HTMLInputElement>;
}) {
  const [shown, setShown] = useState(false);
  const errId = `${id}-error`;
  const hintId = `${id}-hint`;
  const describedBy = [error ? errId : null, hint ? hintId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div>
      <label htmlFor={id} className={labelCls}>{label}</label>
      <div className="relative mt-1">
        <input
          ref={ref}
          id={id}
          name={name}
          type={shown ? "text" : "password"}
          inputMode="numeric"
          autoComplete={autoComplete}
          pattern="\d{6}"
          minLength={6}
          maxLength={6}
          required
          spellCheck={false}
          onInput={(e) => {
            const el = e.currentTarget;
            const digits = el.value.replace(/\D/g, "").slice(0, 6);
            if (digits !== el.value) el.value = digits;
          }}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`${inputCls} pr-12 font-mono text-lg tracking-[0.4em] sm:text-lg`}
        />
        <button
          type="button"
          onClick={() => setShown((s) => !s)}
          aria-pressed={shown}
          aria-controls={id}
          aria-label={shown ? `Hide ${label}` : `Show ${label}`}
          className="tap absolute inset-y-0 right-0 grid w-11 place-items-center rounded-r-md text-ink-2 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent"
        >
          {shown ? <EyeSlash size={20} aria-hidden /> : <Eye size={20} aria-hidden />}
        </button>
      </div>
      {hint && !error && <p id={hintId} className="mt-1 text-xs text-ink-3">{hint}</p>}
      {error && <p id={errId} role="alert" className="mt-1 text-sm text-danger">{error}</p>}
    </div>
  );
}
