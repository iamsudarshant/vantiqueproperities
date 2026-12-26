"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { Envelope, Phone, SignIn } from "@/components/icons";
import { Spinner } from "@/components/project/Spinner";
import { btn, inputCls, labelCls } from "@/components/ui";
import { mpinLoginAction, type MpinLoginState } from "./actions";
import { MpinInput } from "@/components/auth/MpinInput";

const initial: MpinLoginState = { kind: "email" };

/** `next`: validated return-to path (login/page.tsx); re-validated by the action. */
export function MpinLoginForm({ next }: { next?: string | null }) {
  const [state, action, pending] = useActionState(mpinLoginAction, initial);
  const [kind, setKind] = useState<MpinLoginState["kind"]>(state.kind);
  const idRef = useRef<HTMLInputElement>(null);
  const pinRef = useRef<HTMLInputElement>(null);
  const first = useRef(true);

  // After a failed submit, keep the chosen tab and move focus to the field with the error.
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (state.field === "identifier") idRef.current?.focus();
    else if (state.field === "mpin") {
      if (pinRef.current) pinRef.current.value = "";
      pinRef.current?.focus();
    }
  }, [state]);

  const idErr = state.field === "identifier" ? state.error : undefined;
  const pinErr = state.field === "mpin" ? state.error : undefined;
  const sameKind = state.kind === kind;

  return (
    <form action={action} className="space-y-4" noValidate>
      {next && <input type="hidden" name="next" value={next} />}
      <fieldset>
        <legend className={labelCls}>Sign in with</legend>
        <div className="mt-1 grid grid-cols-2 gap-1 rounded-md bg-surface-2 p-1">
          {([
            ["email", "Email", Envelope],
            ["phone", "Mobile", Phone],
          ] as const).map(([value, label, Icon]) => (
            <label
              key={value}
              className={`flex h-9 cursor-pointer items-center justify-center gap-1.5 rounded text-sm font-semibold transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${
                kind === value ? "bg-surface text-ink shadow-xs" : "text-ink-2 hover:text-ink"
              }`}
            >
              <input
                type="radio"
                name="kind"
                value={value}
                checked={kind === value}
                onChange={() => setKind(value)}
                className="sr-only"
              />
              <Icon size={18} aria-hidden />
              {label}
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <label htmlFor="mpin-identifier" className={labelCls}>{kind === "phone" ? "Mobile number" : "Email"}</label>
        <input
          key={kind}
          ref={idRef}
          id="mpin-identifier"
          name="identifier"
          type={kind === "phone" ? "tel" : "email"}
          inputMode={kind === "phone" ? "tel" : "email"}
          autoComplete={kind === "phone" ? "tel" : "username"}
          required
          placeholder={kind === "phone" ? "10-digit mobile number" : "you@example.com"}
          defaultValue={sameKind ? state.identifier : undefined}
          aria-invalid={idErr ? true : undefined}
          aria-describedby={idErr ? "mpin-identifier-error" : kind === "phone" ? "mpin-identifier-hint" : undefined}
          className={`mt-1 ${inputCls}`}
        />
        {kind === "phone" && !idErr && (
          <p id="mpin-identifier-hint" className="mt-1 text-xs text-ink-3">Indian numbers can be entered without +91.</p>
        )}
        {idErr && (
          <p id="mpin-identifier-error" role="alert" className="mt-1 text-sm text-danger">{idErr}</p>
        )}
      </div>

      <MpinInput ref={pinRef} id="login-mpin" name="mpin" label="MPIN" autoComplete="current-password" error={pinErr} />

      <button type="submit" disabled={pending} aria-busy={pending || undefined} className={btn({ variant: "primary", className: "w-full" })}>
        {pending ? <Spinner size={20} /> : <SignIn size={20} aria-hidden />}
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
