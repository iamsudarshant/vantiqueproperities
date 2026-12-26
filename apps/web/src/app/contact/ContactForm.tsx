"use client";

import Link from "next/link";
import { useActionState, useEffect, useId, useRef, type ReactNode } from "react";
import { CheckCircle, PaperPlaneRight, WarningCircle } from "@/components/icons";
import { btn, inputCls, labelCls } from "@/components/ui";
import { CONTACT_SUBJECTS } from "@/lib/content/contact-schema";
import { useActionToast } from "@/lib/toast";
import { submitContact, type ContactState } from "./actions";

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

const describedBy = (...ids: (string | false | null | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

export function ContactForm({ defaultSubject }: { defaultSubject?: string }) {
  const [s, action, pending] = useActionState<ContactState, FormData>(submitContact, {});
  useActionToast(s, "Message sent. We will get back to you soon.");
  const formRef = useRef<HTMLFormElement>(null);
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  const fe = s.fieldErrors ?? {};
  const v = s.values ?? {};

  useEffect(() => {
    if (!s.fieldErrors) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [s]);

  if (s.ok) {
    return (
      <div role="status" className="rounded-lg border border-line bg-surface p-6 text-center shadow-xs" data-contact-success>
        <CheckCircle size={32} weight="fill" className="mx-auto text-verified" aria-hidden />
        <p className="mt-2 font-display text-xl font-semibold text-ink">Thank you, your message has been received{s.id ? ` (reference #${s.id})` : ""}.</p>
        <p className="mt-2 text-sm text-ink-2">Our team will reply to the email address you gave.</p>
      </div>
    );
  }

  const subject = v.subject || (defaultSubject && (CONTACT_SUBJECTS as readonly string[]).includes(defaultSubject) ? defaultSubject : "");

  return (
    <form
      ref={formRef}
      key={JSON.stringify(s.values ?? {})}
      action={action}
      aria-label="Contact form"
      aria-describedby={id("intro")}
      noValidate
      className="space-y-5 rounded-lg border border-line bg-surface p-5 shadow-xs md:p-6"
    >
      <div>
        <h2 className="font-display text-xl font-semibold text-ink">Send us a message</h2>
        <p id={id("intro")} className="mt-1 text-sm text-ink-2">
          Fields marked <span aria-hidden="true" className="text-danger">*</span><span className="sr-only">with an asterisk</span> are required.
        </p>
      </div>
      {s.error && (
        <p role="alert" className="flex items-start gap-2 rounded-md bg-danger-soft px-3 py-2 text-sm font-medium text-danger">
          <WarningCircle size={18} weight="fill" className="mt-px shrink-0" aria-hidden />
          {s.error}
        </p>
      )}
      {/* Honeypot: hidden from people and assistive tech; bots that fill it are silently dropped. */}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>Website <input name="website" tabIndex={-1} autoComplete="off" /></label>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor={id("name")} className={labelCls}>Name<Required /></label>
          <input id={id("name")} name="name" autoComplete="name" required maxLength={100} aria-invalid={fe.name ? true : undefined}
            aria-describedby={describedBy(fe.name && id("name-err"))} defaultValue={v.name} className={`mt-1 ${inputCls}`} />
          <FieldError id={id("name-err")}>{fe.name}</FieldError>
        </div>
        <div>
          <label htmlFor={id("email")} className={labelCls}>Email<Required /></label>
          <input id={id("email")} name="email" type="email" autoComplete="email" required maxLength={254} aria-invalid={fe.email ? true : undefined}
            aria-describedby={describedBy(fe.email && id("email-err"))} defaultValue={v.email} className={`mt-1 ${inputCls}`} />
          <FieldError id={id("email-err")}>{fe.email}</FieldError>
        </div>
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor={id("phone")} className={labelCls}>Phone <span className="font-normal text-ink-3">(optional)</span></label>
          <input id={id("phone")} name="phone" type="tel" inputMode="tel" autoComplete="tel" maxLength={20} aria-invalid={fe.phone ? true : undefined}
            aria-describedby={describedBy(fe.phone && id("phone-err"))} defaultValue={v.phone} className={`mt-1 ${inputCls}`} />
          <FieldError id={id("phone-err")}>{fe.phone}</FieldError>
        </div>
        <div>
          <label htmlFor={id("subject")} className={labelCls}>Subject<Required /></label>
          <select id={id("subject")} name="subject" required defaultValue={subject} aria-invalid={fe.subject ? true : undefined}
            aria-describedby={describedBy(fe.subject && id("subject-err"))} className={`mt-1 ${inputCls}`}>
            <option value="" disabled>Choose a subject</option>
            {CONTACT_SUBJECTS.map((x) => <option key={x}>{x}</option>)}
          </select>
          <FieldError id={id("subject-err")}>{fe.subject}</FieldError>
        </div>
      </div>

      <div>
        <label htmlFor={id("message")} className={labelCls}>Message<Required /></label>
        <textarea id={id("message")} name="message" rows={6} required maxLength={2000} aria-invalid={fe.message ? true : undefined}
          aria-describedby={describedBy(fe.message && id("message-err"), id("message-hint"))} defaultValue={v.message} className={`mt-1 ${inputCls}`} />
        <FieldError id={id("message-err")}>{fe.message}</FieldError>
        <p id={id("message-hint")} className="mt-1 text-xs text-ink-2">Reporting a correction? Include the project name or MahaRERA registration number.</p>
      </div>

      <div>
        <div className="flex items-start gap-2.5">
          <input id={id("consent")} type="checkbox" name="consent" required defaultChecked={v.consent === "on"} aria-invalid={fe.consent ? true : undefined}
            aria-describedby={describedBy(fe.consent && id("consent-err"))} className="mt-0.5 h-5 w-5 shrink-0 accent-accent" />
          <label htmlFor={id("consent")} className="text-sm text-ink-2">
            I agree that Vantique Properties may use these details to reply to my message, as described in the{" "}
            <Link href="/privacy" className="font-medium text-accent underline underline-offset-2 hover:text-accent-strong">privacy policy</Link>.<Required />
          </label>
        </div>
        <FieldError id={id("consent-err")}>{fe.consent}</FieldError>
      </div>

      <button type="submit" disabled={pending} className={btn({ variant: "primary", className: "w-full sm:w-auto" })}>
        <PaperPlaneRight size={18} aria-hidden />
        {pending ? "Sending…" : "Send message"}
      </button>
    </form>
  );
}
