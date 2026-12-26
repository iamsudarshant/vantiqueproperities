"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle, Envelope, SignIn, WarningCircle } from "@/components/icons";
import { Spinner } from "@/components/project/Spinner";
import { btn, inputCls, labelCls } from "@/components/ui";
import { loginAction, type LoginState } from "./actions";

const initial: LoginState = { step: "email" };
type Intent = "request" | "verify" | "change";

/** `next`: validated return-to path (login/page.tsx); re-validated by the action. */
export function LoginForm({ next }: { next?: string | null }) {
  const [state, action, pending] = useActionState(loginAction, initial);
  const [intent, setIntent] = useState<Intent>("request");
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const first = useRef(true);
  const busy = (i: Intent) => pending && intent === i;

  // Move focus to the field that needs attention after each step (not on first load).
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (state.step === "code") codeRef.current?.focus();
    else emailRef.current?.focus();
  }, [state]);

  const step = state.step === "email" ? 1 : 2;

  return (
    <form action={action} className="space-y-4" noValidate aria-describedby={state.error ? "login-error" : undefined}>
      {next && <input type="hidden" name="next" value={next} />}
      <ol className="flex items-center gap-2 text-xs font-medium" aria-label="Sign-in steps">
        {["Email", "Code"].map((label, i) => {
          const n = i + 1;
          const done = n < step;
          const current = n === step;
          return (
            <li key={label} className={`flex items-center gap-1.5 ${current ? "text-ink" : "text-ink-2"}`} aria-current={current ? "step" : undefined}>
              <span
                aria-hidden
                className={`grid h-5 w-5 place-items-center rounded-full text-[11px] ${done ? "bg-verified text-on-accent" : current ? "bg-navy text-on-accent" : "bg-surface-3 text-ink-2"}`}
              >
                {done ? <CheckCircle size={14} weight="fill" /> : n}
              </span>
              <span>
                <span className="sr-only">Step {n} of 2: </span>
                {label}
                {done && <span className="sr-only"> (done)</span>}
              </span>
              {n === 1 && <span aria-hidden className="mx-1 h-px w-6 bg-line-strong" />}
            </li>
          );
        })}
      </ol>

      {state.error && (
        <div id="login-error" role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
          <WarningCircle size={20} weight="fill" className="shrink-0" aria-hidden />
          <p>{state.error}</p>
        </div>
      )}

      {state.step === "email" ? (
        <>
          <div>
            <label htmlFor="login-email" className={labelCls}>Email</label>
            <input
              ref={emailRef}
              id="login-email"
              name="email"
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              placeholder="you@example.com"
              defaultValue={state.email}
              aria-invalid={state.error ? true : undefined}
              aria-describedby={state.error ? "login-error" : undefined}
              className={`mt-1 ${inputCls}`}
            />
          </div>
          <button
            name="intent"
            value="request"
            onClick={() => setIntent("request")}
            disabled={pending}
            aria-busy={busy("request") || undefined}
            className={btn({ variant: "primary", className: "w-full" })}
          >
            {busy("request") ? <Spinner size={20} /> : <Envelope size={20} aria-hidden />}
            {busy("request") ? "Sending code…" : "Email me a code"}
          </button>
        </>
      ) : (
        <>
          <input type="hidden" name="email" value={state.email ?? ""} />
          {state.info && (
            <div role="status" className="rounded-md bg-accent-soft px-3 py-2 text-sm text-ink">
              <p className="font-medium">{state.info}</p>
              <p className="mt-0.5 text-ink-2">
                Sent to <span className="font-medium text-ink wrap-anywhere">{state.email}</span>. Check your spam folder if it hasn&apos;t arrived.
              </p>
            </div>
          )}
          <div>
            <label htmlFor="login-code" className={labelCls}>6-digit code</label>
            <input
              ref={codeRef}
              id="login-code"
              name="code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              placeholder="123456"
              aria-invalid={state.error ? true : undefined}
              aria-describedby={state.error ? "login-error" : undefined}
              className={`mt-1 ${inputCls} text-center font-mono text-lg tracking-[0.4em] sm:text-lg`}
            />
          </div>
          <button
            name="intent"
            value="verify"
            onClick={() => setIntent("verify")}
            disabled={pending}
            aria-busy={busy("verify") || undefined}
            className={btn({ variant: "primary", className: "w-full" })}
          >
            {busy("verify") ? <Spinner size={20} /> : <SignIn size={20} aria-hidden />}
            {busy("verify") ? "Checking…" : "Sign in"}
          </button>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              name="intent"
              value="change"
              formNoValidate
              onClick={() => setIntent("change")}
              disabled={pending}
              className={btn({ variant: "ghost", size: "sm" })}
            >
              <ArrowLeft size={16} aria-hidden />
              Use a different email
            </button>
            <button
              name="intent"
              value="request"
              formNoValidate
              onClick={() => setIntent("request")}
              disabled={pending}
              aria-busy={busy("request") || undefined}
              className={btn({ variant: "ghost", size: "sm" })}
            >
              {busy("request") ? "Sending…" : "Send a new code"}
            </button>
          </div>
        </>
      )}
    </form>
  );
}
