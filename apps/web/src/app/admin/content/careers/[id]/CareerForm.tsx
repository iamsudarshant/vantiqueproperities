"use client";

import { useActionState } from "react";
import { CheckCircle, FloppyDisk, WarningCircle } from "@/components/icons";
import { btn, inputCls, labelCls } from "@/components/ui";
import { CAREER_STATUSES, EMPLOYMENT_LABEL, EMPLOYMENT_TYPES } from "@/lib/content/content-schema";
import { saveCareerAction, type FormState } from "../../actions";

export type CareerFormInitial = { id: number | null; title: string; location: string; employmentType: string; summary: string; body: string; status: string; sortOrder: string };

const STATUS_LABEL: Record<string, string> = { draft: "Draft (not public)", open: "Open (shown on /careers)", closed: "Closed (not public)" };

function Err({ id, msg }: { id: string; msg?: string }) {
  return msg ? <p id={id} className="mt-1 text-xs font-medium text-danger">{msg}</p> : null;
}

export function CareerForm({ initial, saved }: { initial: CareerFormInitial; saved?: boolean }) {
  const [s, action, pending] = useActionState<FormState, FormData>(saveCareerAction, saved ? { ok: true, message: "Opening saved." } : {});
  const v: Record<string, string> = s.values ?? (initial as unknown as Record<string, string>);
  const e = s.errors ?? {};
  const field = (k: string) => ({ id: `career-${k}`, name: k, "aria-invalid": e[k] ? true : undefined, "aria-describedby": e[k] ? `career-${k}-err` : undefined });
  return (
    <form action={action} key={JSON.stringify(s.values ?? {})} className="space-y-5 rounded-lg border border-line bg-surface p-4 shadow-xs md:p-5" aria-label="Career opening" noValidate>
      {s.message && (
        <p role={s.ok ? "status" : "alert"} className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${s.ok ? "bg-verified-soft text-verified" : "bg-danger-soft text-danger"}`}>
          {s.ok ? <CheckCircle size={18} weight="fill" aria-hidden /> : <WarningCircle size={18} weight="fill" aria-hidden />}
          {s.message}
        </p>
      )}
      {initial.id && <input type="hidden" name="id" value={initial.id} />}
      <div>
        <label htmlFor="career-title" className={labelCls}>Role title</label>
        <input {...field("title")} defaultValue={v.title} maxLength={160} className={`mt-1 ${inputCls}`} />
        <Err id="career-title-err" msg={e.title} />
      </div>
      <div className="grid gap-5 md:grid-cols-3">
        <div>
          <label htmlFor="career-employmentType" className={labelCls}>Type</label>
          <select {...field("employmentType")} defaultValue={v.employmentType} className={`mt-1 ${inputCls}`}>
            {EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_LABEL[t]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="career-location" className={labelCls}>Location</label>
          <input {...field("location")} defaultValue={v.location} maxLength={160} placeholder="e.g. Thane (on-site)" className={`mt-1 ${inputCls}`} />
          <Err id="career-location-err" msg={e.location} />
        </div>
        <div>
          <label htmlFor="career-status" className={labelCls}>Status</label>
          <select {...field("status")} defaultValue={v.status} className={`mt-1 ${inputCls}`}>
            {CAREER_STATUSES.map((t) => <option key={t} value={t}>{STATUS_LABEL[t]}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor="career-summary" className={labelCls}>Summary</label>
        <textarea {...field("summary")} rows={2} defaultValue={v.summary} maxLength={400} className={`mt-1 ${inputCls}`} />
        <Err id="career-summary-err" msg={e.summary} />
      </div>
      <div>
        <label htmlFor="career-body" className={labelCls}>Full description (Markdown)</label>
        <textarea {...field("body")} rows={12} defaultValue={v.body} className={`mt-1 font-mono ${inputCls}`} />
        <Err id="career-body-err" msg={e.body} />
      </div>
      <div className="max-w-40">
        <label htmlFor="career-sortOrder" className={labelCls}>Sort order</label>
        <input {...field("sortOrder")} type="number" defaultValue={v.sortOrder} className={`mt-1 ${inputCls}`} />
        <Err id="career-sortOrder-err" msg={e.sortOrder} />
      </div>
      <button type="submit" disabled={pending} className={btn({ variant: "primary" })}>
        <FloppyDisk size={18} aria-hidden />
        {pending ? "Saving…" : "Save opening"}
      </button>
    </form>
  );
}
