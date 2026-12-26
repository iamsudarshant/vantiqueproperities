"use client";

import { useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { submitEnquiry, type EnquiryState } from "@/app/actions/engagement";
import { ChatCircleText, CheckCircle, PaperPlaneRight, WarningCircle } from "@/components/icons";
import { btn, inputCls, labelCls } from "@/components/ui";
import { BUDGET_BANDS, ENQUIRY_TYPES } from "@/lib/enquiry-schema";
import { useActionToast } from "@/lib/toast";
import { Spinner } from "./Spinner";

const TYPE_LABEL: Record<(typeof ENQUIRY_TYPES)[number], string> = {
  brochure: "Brochure", price: "Price & availability", site_visit: "Site visit", callback: "Call me back", general: "General question",
};

function Required() {
  return (
    <span aria-hidden="true" className="ml-0.5 text-danger">
      *
    </span>
  );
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

/** ids for aria-describedby, skipping the ones that aren't rendered. */
const describedBy = (...ids: (string | false | null | undefined)[]) => ids.filter(Boolean).join(" ") || undefined;

export function EnquiryForm({ projectSlug, projectName }: { projectSlug?: string; projectName?: string }) {
  const [s, action, pending] = useActionState<EnquiryState, FormData>(submitEnquiry, {});
  useActionToast(s, "Enquiry sent. Our team will contact you.");
  const [utm, setUtm] = useState<Record<string, string>>({});
  const [pageUrl, setPageUrl] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  const fe = s.fieldErrors ?? {};
  const v = s.values ?? {};

  useEffect(() => {
    // Capture campaign parameters from the landing URL (deep links / ads).
    const p = new URLSearchParams(window.location.search);
    const u: Record<string, string> = {};
    p.forEach((val, k) => { if (k.startsWith("utm_")) u[k] = val; });
    setUtm(u); // eslint-disable-line react-hooks/set-state-in-effect -- reads browser-only state once after mount
    setPageUrl(window.location.href);
  }, []);

  // After a failed submit, move focus to the first invalid field (in DOM order).
  useEffect(() => {
    if (!s.fieldErrors) return;
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [s]);

  if (s.ok) {
    return (
      <div role="status" className="rounded-lg border border-line bg-surface p-5 text-center text-sm">
        <CheckCircle size={32} weight="fill" className="mx-auto text-verified" aria-hidden />
        <p className="mt-2 text-base font-semibold text-ink">Thank you, your enquiry is received{s.id ? ` (#${s.id})` : ""}.</p>
        <p className="mt-1 text-ink-2">Our team will contact you using the details you gave. We do not share your details with anyone else without asking.</p>
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      // React 19 resets uncontrolled fields after an action; re-mount with the returned values so nothing typed is lost.
      key={JSON.stringify(s.values ?? {})}
      action={action}
      aria-label="Enquiry form"
      aria-describedby={id("intro")}
      noValidate
      className="space-y-4 rounded-lg border border-line bg-surface p-4"
    >
      <div>
        <h2 className="flex items-center gap-2 text-base font-semibold text-ink">
          <ChatCircleText size={20} className="text-accent" aria-hidden />
          Enquire{projectName ? " about this project" : ""}
        </h2>
        <p id={id("intro")} className="mt-1 text-xs text-ink-2">
          Fields marked <span aria-hidden="true" className="text-danger">*</span>
          <span className="sr-only">with an asterisk</span> are required. Give a mobile number or an email.
        </p>
      </div>

      {projectSlug && <input type="hidden" name="projectSlug" value={projectSlug} />}
      <input type="hidden" name="pageUrl" value={pageUrl} />
      {Object.entries(utm).map(([k, val]) => <input key={k} type="hidden" name={k} value={val} />)}
      {/* Honeypot: hidden from people and assistive tech; bots that fill it are silently dropped. */}
      <div aria-hidden className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>Website <input name="website" tabIndex={-1} autoComplete="off" /></label>
      </div>

      <div>
        <label htmlFor={id("type")} className={labelCls}>I want</label>
        <select id={id("type")} name="enquiryType" className={`mt-1 ${inputCls}`} defaultValue={v.enquiryType || "price"}>
          {ENQUIRY_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
        </select>
      </div>

      <div>
        <label htmlFor={id("name")} className={labelCls}>Name<Required /></label>
        <input
          id={id("name")}
          name="name"
          autoComplete="name"
          required
          aria-invalid={fe.name ? true : undefined}
          aria-describedby={describedBy(fe.name && id("name-err"))}
          defaultValue={v.name}
          className={`mt-1 ${inputCls}`}
        />
        <FieldError id={id("name-err")}>{fe.name}</FieldError>
      </div>

      <div>
        <label htmlFor={id("phone")} className={labelCls}>Mobile / WhatsApp</label>
        <input
          id={id("phone")}
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          placeholder="e.g. 98200 12345"
          aria-invalid={fe.phone ? true : undefined}
          aria-describedby={describedBy(fe.phone && id("phone-err"), id("phone-hint"))}
          defaultValue={v.phone}
          className={`mt-1 ${inputCls}`}
        />
        <FieldError id={id("phone-err")}>{fe.phone}</FieldError>
        <p id={id("phone-hint")} className="mt-1 text-xs text-ink-2">Mobile or email: at least one is needed so we can reply.</p>
      </div>

      <div>
        <label htmlFor={id("email")} className={labelCls}>Email</label>
        <input
          id={id("email")}
          name="email"
          type="email"
          autoComplete="email"
          placeholder="e.g. you@example.com"
          aria-invalid={fe.email ? true : undefined}
          aria-describedby={describedBy(fe.email && id("email-err"))}
          defaultValue={v.email}
          className={`mt-1 ${inputCls}`}
        />
        <FieldError id={id("email-err")}>{fe.email}</FieldError>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={id("budget")} className={labelCls}>Budget</label>
          <select id={id("budget")} name="budgetBand" className={`mt-1 ${inputCls}`} defaultValue={v.budgetBand ?? ""}>
            <option value="">Prefer not to say</option>
            {BUDGET_BANDS.map((b) => <option key={b}>{b}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={id("time")} className={labelCls}>Best time to call</label>
          <input
            id={id("time")}
            name="preferredTime"
            placeholder="e.g. weekdays after 6pm"
            maxLength={80}
            aria-invalid={fe.preferredTime ? true : undefined}
            aria-describedby={describedBy(fe.preferredTime && id("time-err"))}
            defaultValue={v.preferredTime}
            className={`mt-1 ${inputCls}`}
          />
          <FieldError id={id("time-err")}>{fe.preferredTime}</FieldError>
        </div>
      </div>

      <div>
        <label htmlFor={id("message")} className={labelCls}>Message</label>
        <textarea
          id={id("message")}
          name="message"
          rows={3}
          maxLength={1000}
          aria-invalid={fe.message ? true : undefined}
          aria-describedby={describedBy(fe.message && id("message-err"))}
          defaultValue={v.message}
          className={`mt-1 ${inputCls}`}
        />
        <FieldError id={id("message-err")}>{fe.message}</FieldError>
      </div>

      <div className="flex items-start gap-2.5">
        <input
          id={id("consent")}
          type="checkbox"
          name="consent"
          required
          defaultChecked={v.consent === "on"}
          aria-invalid={fe.consent ? true : undefined}
          aria-describedby={describedBy(fe.consent && id("consent-err"))}
          className="mt-0.5 h-4 w-4 shrink-0 accent-navy"
        />
        <label htmlFor={id("consent")} className="text-sm text-ink-2">
          I agree to be contacted by phone, WhatsApp or email about this enquiry.<Required />
          {/* Inside the label so the label + error read as one unit; aria-hidden keeps it out of the accessible
              name, and the checkbox still announces it through aria-describedby. */}
          {fe.consent && (
            <span id={id("consent-err")} aria-hidden="true" className="mt-1 flex items-start gap-1 text-xs font-medium text-danger">
              <WarningCircle size={16} weight="fill" className="mt-px shrink-0" aria-hidden />
              <span>{fe.consent}</span>
            </span>
          )}
        </label>
      </div>

      {s.error && (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-sm text-danger">
          <WarningCircle size={20} weight="fill" className="shrink-0" aria-hidden />
          <p>{s.error}</p>
        </div>
      )}

      <button type="submit" disabled={pending} aria-busy={pending || undefined} className={btn({ variant: "primary", className: "w-full" })}>
        {pending ? <Spinner size={20} /> : <PaperPlaneRight size={20} aria-hidden />}
        {pending ? "Sending…" : "Send enquiry"}
      </button>
    </form>
  );
}
