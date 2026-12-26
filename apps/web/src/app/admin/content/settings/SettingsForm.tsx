"use client";

import { useActionState } from "react";
import { CheckCircle, FloppyDisk, WarningCircle } from "@/components/icons";
import { btn, inputCls, labelCls } from "@/components/ui";
import { SETTING_DEFS, SETTING_GROUP_LABEL, type SettingGroup, type SiteSettings } from "@/lib/content/settings-schema";
import { saveSettingsAction, type FormState } from "../actions";

const GROUPS = Object.keys(SETTING_GROUP_LABEL) as SettingGroup[];

const INPUT_TYPE = { email: "email", phone: "tel", url: "url", date: "date", months: "number", text: "text", multiline: "text" } as const;

export function SettingsForm({ initial }: { initial: SiteSettings }) {
  const [s, action, pending] = useActionState<FormState, FormData>(saveSettingsAction, {});
  const values: Record<string, string> = s.values ?? (initial as Record<string, string>);
  const errors = s.errors ?? {};
  return (
    <form action={action} key={JSON.stringify(s.values ?? initial)} className="space-y-6" aria-label="Site settings" noValidate>
      {s.message && (
        <p role={s.ok ? "status" : "alert"} className={`flex items-center gap-2 rounded-md px-3 py-2 text-sm font-medium ${s.ok ? "bg-verified-soft text-verified" : "bg-danger-soft text-danger"}`}>
          {s.ok ? <CheckCircle size={18} weight="fill" aria-hidden /> : <WarningCircle size={18} weight="fill" aria-hidden />}
          {s.message}
        </p>
      )}
      {GROUPS.map((g) => (
        <fieldset key={g} className="rounded-lg border border-line bg-surface p-4 shadow-xs md:p-5">
          <legend className="px-1 font-display text-lg font-semibold text-ink">{SETTING_GROUP_LABEL[g]}</legend>
          <div className="mt-2 grid gap-5 md:grid-cols-2">
            {SETTING_DEFS.filter((d) => d.group === g).map((d) => {
              const id = d.key;
              const v = values[d.key] ?? "";
              const err = errors[d.key];
              const missing = d.required && !v;
              const describe = [err && `${id}-err`, "hint" in d && d.hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;
              return (
                <div key={d.key} className={d.kind === "multiline" ? "md:col-span-2" : ""}>
                  <div className="flex flex-wrap items-center gap-2">
                    <label htmlFor={id} className={labelCls}>{d.label}</label>
                    {missing && <span className="rounded-full bg-indicative-soft px-2 py-0.5 text-xs font-medium text-indicative-strong" data-needed={d.key}>Needed before go-live</span>}
                  </div>
                  {d.kind === "multiline" ? (
                    <textarea id={id} name={d.key} rows={3} defaultValue={v} maxLength={"max" in d ? d.max : undefined} aria-invalid={err ? true : undefined} aria-describedby={describe} className={`mt-1 ${inputCls}`} />
                  ) : (
                    <input
                      id={id}
                      name={d.key}
                      type={INPUT_TYPE[d.kind]}
                      defaultValue={v}
                      maxLength={"max" in d ? d.max : undefined}
                      min={d.kind === "months" ? 1 : undefined}
                      max={d.kind === "months" ? 120 : undefined}
                      aria-invalid={err ? true : undefined}
                      aria-describedby={describe}
                      className={`mt-1 ${inputCls}`}
                    />
                  )}
                  {err && <p id={`${id}-err`} className="mt-1 text-xs font-medium text-danger">{err}</p>}
                  {"hint" in d && d.hint && <p id={`${id}-hint`} className="mt-1 text-xs text-ink-2">{d.hint}</p>}
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}
      <div className="sticky bottom-0 -mx-4 border-t border-line bg-surface-2/95 px-4 py-3 backdrop-blur md:mx-0 md:rounded-lg md:border">
        <button type="submit" disabled={pending} className={btn({ variant: "primary" })}>
          <FloppyDisk size={18} aria-hidden />
          {pending ? "Saving…" : "Save settings"}
        </button>
        <span className="ml-3 text-xs text-ink-2">Every change is recorded in the audit log. Blank values are hidden on the public pages.</span>
      </div>
    </form>
  );
}
