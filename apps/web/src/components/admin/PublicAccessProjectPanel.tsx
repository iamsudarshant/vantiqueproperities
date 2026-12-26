"use client";

import { useActionState, useId, useState } from "react";
import { Plus, Warning } from "@phosphor-icons/react";
import { Badge } from "@/components/admin/Page";
import { FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { PublicAccessControls } from "@/components/admin/PublicAccessControls";
import { inputCls, labelCls } from "@/components/ui";
import { accessRuleAction, type AccessFormState } from "@/app/admin/public-access/actions";

export type ProjectOverride = { key: string; label: string; group: string; isPublic: boolean; globalPublic: boolean; sensitive: boolean; updatedAt: string | null; updatedBy: string | null };
export type OverrideOption = { key: string; label: string; group: string; globalPublic: boolean; sensitive: boolean };

const stateBadge = (pub: boolean) => <Badge tone={pub ? "verified" : "neutral"}>{pub ? "Public" : "Locked"}</Badge>;

/**
 * "Public access" panel on Admin → Projects → [id] (admin only): this project's overrides of the global policy.
 * Every item without an override inherits the global setting (Admin → Public access).
 */
export function PublicAccessProjectPanel({ projectId, overrides, options }: { projectId: number; overrides: ProjectOverride[]; options: OverrideOption[] }) {
  const [state, action] = useActionState<AccessFormState, FormData>(accessRuleAction, {});
  const uid = useId();
  const [key, setKey] = useState("");
  const [value, setValue] = useState<"public" | "locked">("locked");
  const [confirmed, setConfirmed] = useState(false);
  const opt = options.find((o) => o.key === key);
  const needsConfirm = !!opt?.sensitive && value === "public";
  const groups = [...new Set(options.map((o) => o.group))];

  return (
    <div className="space-y-5" data-public-access-panel>
      {overrides.length === 0 ? (
        <p className="text-sm text-ink-2">No overrides: every section and field inherits the global setting.</p>
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line" aria-label="Overrides for this project">
          {overrides.map((o) => (
            <li key={o.key} className="flex flex-col gap-3 p-3 sm:flex-row sm:items-start sm:justify-between" data-override={o.key}>
              <div className="min-w-0 text-sm">
                <p className="font-medium text-ink">{o.label} <span className="font-normal text-ink-3">· {o.group}</span></p>
                <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-ink-2">
                  This project: {stateBadge(o.isPublic)} <span>Global: {o.globalPublic ? "public" : "locked"}</span>
                  {o.updatedAt && <span className="text-ink-3">· set {o.updatedAt}{o.updatedBy ? ` by ${o.updatedBy}` : ""}</span>}
                </p>
              </div>
              <PublicAccessControls scope={projectId} itemKey={o.key} label={o.label} isPublic={o.isPublic} hasRule sensitive={o.sensitive} resetLabel="Inherit global" />
            </li>
          ))}
        </ul>
      )}

      <form action={action} className="space-y-3 rounded-md bg-surface-2 p-3" aria-labelledby={`${uid}-title`} data-add-override>
        <h3 id={`${uid}-title`} className="text-sm font-semibold text-ink">Add override</h3>
        <input type="hidden" name="scope" value={projectId} />
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div>
            <label htmlFor={`${uid}-key`} className={labelCls}>Section or field</label>
            <select id={`${uid}-key`} name="key" required value={key} onChange={(e) => { setKey(e.target.value); setConfirmed(false); }} className={`mt-1 ${inputCls}`}>
              <option value="">Choose…</option>
              {groups.map((g) => (
                <optgroup key={g} label={g}>
                  {options.filter((o) => o.group === g).map((o) => (
                    <option key={o.key} value={o.key}>{o.label} (global: {o.globalPublic ? "public" : "locked"})</option>
                  ))}
                </optgroup>
              ))}
            </select>
          </div>
          <fieldset>
            <legend className={labelCls}>For this project</legend>
            <div className="mt-1 flex h-11 items-center gap-4 text-sm">
              {(["locked", "public"] as const).map((v) => (
                <label key={v} className="flex items-center gap-1.5">
                  <input type="radio" name="value" value={v} checked={value === v} onChange={() => { setValue(v); setConfirmed(false); }} className="h-4 w-4 accent-accent" />
                  {v === "public" ? "Public" : "Locked"}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        {needsConfirm && (
          <label className="flex items-start gap-2 rounded-md border border-indicative/40 bg-indicative-soft p-2 text-sm text-indicative-strong">
            <input type="checkbox" name="confirmed" value="1" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
            <span><Warning size={16} weight="fill" aria-hidden className="mr-1 inline" />“{opt?.label}” is sensitive. I confirm anyone, including search engines, may read it on this project&apos;s page.</span>
          </label>
        )}
        <SubmitButton size="sm" pendingLabel="Saving…" disabled={!key || (needsConfirm && !confirmed)} icon={<Plus size={16} aria-hidden />}>Add override</SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </form>
    </div>
  );
}
