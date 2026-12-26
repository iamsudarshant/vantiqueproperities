"use client";

import Link from "next/link";
import { useActionState, useEffect, useId, useRef, type ReactNode } from "react";
import { CheckCircle, PaperPlaneRight, WarningCircle } from "@/components/icons";
import { btn, inputCls, labelCls } from "@/components/ui";
import { CALL_TIMES, LOOKING_FOR } from "@/lib/content/consultation-schema";
import { BUDGET_BANDS } from "@/lib/enquiry-schema";
import { useActionToast } from "@/lib/toast";
import { submitConsultation, type ConsultState } from "./actions";

function Required() {
  return <span aria-hidden="true" className="ml-0.5 text-danger">*</span>;
}

function FieldError({ id, children }: { id: string; children?: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} className="mt-1 flex items-start gap-1 text-xs font-medium text-danger">
      <WarningCircle size={16} weight="fill" className="mt-px shrink-0" aria-hidden />
      <span>{children}</span>
    </p>
  );
}

export function ConsultationForm({ project }: { project: { slug: string; name: string } | null }) {
  const [s, action, pending] = useActionState<ConsultState, FormData>(submitConsultation, {});
  useActionToast(s, "Consultation request received. Our team will call you.");
  const formRef = useRef<HTMLFormElement>(null);
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  const fe = s.fieldErrors ?? {};
  const v = s.values ?? {};
  const val = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : undefined);
  const looking = Array.isArray(v.lookingFor) ? (v.lookingFor as string[]) : [];
  const invalid = (k: string) => (fe[k] ? { "aria-invalid": true as const, "aria-describedby": id(`${k}-err`) } : {});

  useEffect(() => {
    if (!s.fieldErrors) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [s]);

  if (s.ok) {
    return (
      <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center shadow-xs" data-consult-success>
        <CheckCircle size={32} weight="fill" className="mx-auto text-verified" aria-hidden />
        <p className="mt-2 font-display text-xl font-semibold text-ink">Thank you, we have your request{s.id ? ` (reference #${s.id})` : ""}.</p>
        <p className="mt-2 text-sm text-ink-2">A Vantique advisor will call you on the number you gave, at the time you chose.</p>
        <Link href="/" className={btn({ variant: "secondary", className: "mt-4" })}>Back to the map</Link>
      </div>
    );
  }

  return (
    <form ref={formRef} key={JSON.stringify(s.values ?? {})} action={action} noValidate aria-label="Request a consultation"
      className="space-y-5 rounded-lg border border-line bg-surface p-5 shadow-xs md:p-6" data-consult-form>
      <p className="text-sm text-ink-2">
        Fields marked <span aria-hidden="true" className="text-danger">*</span><span className="sr-only">with an asterisk</span> are required.
      </p>
      {s.error && (
        <p role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
          <WarningCircle size={18} weight="fill" className="mt-px shrink-0" aria-hidden />
          {s.error}
        </p>
      )}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>Website <input name="website" tabIndex={-1} autoComplete="off" /></label>
      </div>
      {project && (
        <p className="rounded-md bg-accent-soft px-3 py-2 text-sm text-ink" data-consult-project>
          About <span className="font-semibold">{project.name}</span>
          <input type="hidden" name="projectSlug" value={project.slug} />
        </p>
      )}

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor={id("name")} className={labelCls}>Name<Required /></label>
          <input id={id("name")} name="name" autoComplete="name" required maxLength={100} defaultValue={val("name")} className={`mt-1 ${inputCls}`} {...invalid("name")} />
          <FieldError id={id("name-err")}>{fe.name}</FieldError>
        </div>
        <div>
          <label htmlFor={id("phone")} className={labelCls}>Mobile number<Required /></label>
          <input id={id("phone")} name="phone" type="tel" inputMode="tel" autoComplete="tel" required maxLength={20} defaultValue={val("phone")} className={`mt-1 ${inputCls}`} {...invalid("phone")} />
          <FieldError id={id("phone-err")}>{fe.phone}</FieldError>
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={id("email")} className={labelCls}>Email <span className="font-normal text-ink-3">(optional)</span></label>
          <input id={id("email")} name="email" type="email" autoComplete="email" maxLength={254} defaultValue={val("email")} className={`mt-1 ${inputCls}`} {...invalid("email")} />
          <FieldError id={id("email-err")}>{fe.email}</FieldError>
        </div>
      </div>

      <fieldset>
        <legend className={labelCls}>Looking for <span className="font-normal text-ink-3">(choose any)</span></legend>
        <div className="mt-2 flex flex-wrap gap-2">
          {LOOKING_FOR.map((o) => (
            <label key={o} className="tap inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-line px-3 py-1.5 text-sm has-[:checked]:border-accent has-[:checked]:bg-accent-soft">
              <input type="checkbox" name="lookingFor" value={o} defaultChecked={looking.includes(o)} className="h-4 w-4 accent-[var(--color-accent)]" />
              {o}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-5 sm:grid-cols-3">
        <div>
          <label htmlFor={id("area")} className={labelCls}>Preferred area</label>
          <input id={id("area")} name="area" maxLength={120} placeholder="e.g. Thane West" defaultValue={val("area")} className={`mt-1 ${inputCls}`} />
        </div>
        <div>
          <label htmlFor={id("budget")} className={labelCls}>Budget</label>
          <select id={id("budget")} name="budgetBand" defaultValue={val("budgetBand") ?? ""} className={`mt-1 ${inputCls}`}>
            <option value="">Not sure yet</option>
            {BUDGET_BANDS.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={id("time")} className={labelCls}>Best time to call</label>
          <select id={id("time")} name="callTime" defaultValue={val("callTime") ?? CALL_TIMES[0]} className={`mt-1 ${inputCls}`}>
            {CALL_TIMES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor={id("msg")} className={labelCls}>Anything else? <span className="font-normal text-ink-3">(optional)</span></label>
        <textarea id={id("msg")} name="message" rows={3} maxLength={1000} defaultValue={val("message")} className={`mt-1 ${inputCls}`} {...invalid("message")} />
        <FieldError id={id("message-err")}>{fe.message}</FieldError>
      </div>

      <div>
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" name="consent" required className="mt-0.5 h-4 w-4 accent-[var(--color-accent)]" {...invalid("consent")} />
          <span>I agree that Vantique Properties may call, WhatsApp or email me about my property search. See the <Link href="/privacy" className="underline underline-offset-2">privacy policy</Link>.<Required /></span>
        </label>
        <FieldError id={id("consent-err")}>{fe.consent}</FieldError>
      </div>

      <button type="submit" disabled={pending} aria-busy={pending || undefined} className={btn({ variant: "primary", className: "w-full sm:w-auto" })}>
        <PaperPlaneRight size={20} aria-hidden />
        {pending ? "Sending…" : "Request a call back"}
      </button>
    </form>
  );
}
