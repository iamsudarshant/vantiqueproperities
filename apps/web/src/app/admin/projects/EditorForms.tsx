"use client";

import { useActionState, useId, useState } from "react";
import { Field, FormMessage, hintId, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Eye, EyeSlash, FloppyDisk, LinkIcon, PencilSimple, Plus, Trash, X, YoutubeLogo } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";
import { RIGHTS, RIGHTS_LABEL } from "@/lib/media";
import { CONFIG_TYPE_LABEL, CONFIG_TYPES, FLAT_CODES, UNIT_TYPES, type ConfigType, type StructuredConfig } from "@/lib/field/config-types";
import { formatRupees } from "@/lib/field/money";
import {
  addConfigAction, addMediaAction, editConfigAction, groupAction, mediaRightsAction, publishAction, removeConfigAction, removeMediaAction,
  updateFieldAction,
} from "./actions";

const TRACEABLE = "Required because every value must be traceable.";
const checkboxLabelCls = "flex items-center gap-2 text-sm text-ink-2";
const checkboxCls = "h-4 w-4 rounded border-line-strong accent-accent";

/* ---------- Details ---------- */
export function FieldForm({
  projectId, field, label, value, multiline, hint,
}: { projectId: number; field: string; label: string; value: string; multiline?: boolean; hint?: string }) {
  const [s, action] = useActionState(updateFieldAction, {});
  const uid = useId();
  const vId = `${uid}-value`;
  const sId = `${uid}-source`;
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="field" value={field} />
      <Field id={vId} label={label} hint={hint}>
        {multiline ? (
          <textarea id={vId} name="value" defaultValue={value} rows={5} className={inputCls} aria-describedby={hint ? hintId(vId) : undefined} />
        ) : (
          <input id={vId} name="value" defaultValue={value} className={inputCls} aria-describedby={hint ? hintId(vId) : undefined} />
        )}
      </Field>
      <Field id={sId} label="Source / evidence" required hint={`URL, document or dated site visit. ${TRACEABLE}`}>
        <input
          id={sId}
          name="sourceNote"
          required
          minLength={5}
          placeholder="e.g. Developer brochure p.2, received 2026-11-16"
          className={inputCls}
          aria-describedby={hintId(sId)}
          aria-invalid={s.ok === false ? true : undefined}
        />
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className={checkboxLabelCls}>
          <input type="checkbox" name="verified" className={checkboxCls} /> Verified with evidence
        </label>
        <SubmitButton pendingLabel="Saving…" size="sm" icon={<FloppyDisk size={16} aria-hidden />}>
          Save<span className="sr-only"> {label.toLowerCase()}</span>
        </SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

export function PublishToggle({ projectId, published }: { projectId: number; published: boolean }) {
  const [s, action] = useActionState(publishAction, {});
  return (
    <form action={action} className="flex flex-col items-start gap-1 sm:items-end">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="publish" value={published ? "0" : "1"} />
      {published ? (
        <SubmitButton
          variant="secondary"
          pendingLabel="Unpublishing…"
          icon={<EyeSlash size={20} aria-hidden />}
          confirm="Unpublish this project? Its public page and map pin will be hidden until it is published again."
        >
          Unpublish
        </SubmitButton>
      ) : (
        <SubmitButton pendingLabel="Publishing…" icon={<Eye size={20} aria-hidden />}>Publish</SubmitButton>
      )}
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

/* ---------- Location: see components/admin/PinEditor.tsx ---------- */

/* ---------- Configurations & prices ---------- */
/**
 * Structured unit type (owner request 2026-12-16): Standard (1 RK … 6 BHK, shop, office…), Converted (e.g. 1.5 BHK
 * converted into 2 BHK) or Jodi (2–3 flats combined, e.g. 1 BHK + 2 BHK). The display label is generated on save.
 */
function ConfigTypeFields({ defaults }: { defaults?: StructuredConfig }) {
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  const [type, setType] = useState<ConfigType>(defaults?.configType ?? "standard");
  const [unit, setUnit] = useState<string>(defaults?.unitType ?? (defaults?.customLabel ? "CUSTOM" : "2BHK"));
  const jodi = defaults?.jodiUnits ?? [];
  const flats = UNIT_TYPES.filter((u) => FLAT_CODES.includes(u.code));
  return (
    <>
      <fieldset className="sm:col-span-2 lg:col-span-3">
        <legend className="text-sm font-medium text-ink">Kind</legend>
        <div className="mt-1 flex flex-wrap gap-x-5 gap-y-2">
          {CONFIG_TYPES.map((t) => (
            <label key={t} className={checkboxLabelCls}>
              <input type="radio" name="configType" value={t} checked={type === t} onChange={() => setType(t)} className={checkboxCls} />
              {CONFIG_TYPE_LABEL[t]}
            </label>
          ))}
        </div>
      </fieldset>
      {type === "jodi" ? (
        <fieldset className="sm:col-span-2 lg:col-span-3">
          <legend className="text-sm font-medium text-ink">Combined units <span className="font-normal text-ink-3">(two, or three for a triple jodi)</span></legend>
          <div className="mt-1 grid gap-3 sm:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <div key={i}>
                <label htmlFor={id(`j${i}`)} className="block text-xs text-ink-2">Unit {i + 1}{i === 2 ? " (optional)" : ""}</label>
                <select id={id(`j${i}`)} name="jodiUnit" defaultValue={jodi[i] ?? (i === 0 ? "1BHK" : i === 1 ? "2BHK" : "")} className={inputCls}>
                  {i === 2 && <option value="">None</option>}
                  {flats.map((u) => <option key={u.code} value={u.code}>{u.label}</option>)}
                </select>
              </div>
            ))}
          </div>
        </fieldset>
      ) : (
        <>
          <Field id={id("unit")} label={type === "converted" ? "Converted into" : "Unit type"} required>
            <select id={id("unit")} name="unitType" value={unit} onChange={(e) => setUnit(e.target.value)} className={inputCls}>
              {(type === "converted" ? flats : UNIT_TYPES).map((u) => <option key={u.code} value={u.code}>{u.label}</option>)}
              {type === "standard" && <option value="CUSTOM">Other (type a label)…</option>}
            </select>
          </Field>
          {type === "converted" && (
            <Field id={id("from")} label="Converted from" hint="The original layout, if known.">
              <select id={id("from")} name="convertedFrom" defaultValue={defaults?.convertedFrom ?? ""} className={inputCls} aria-describedby={hintId(id("from"))}>
                <option value="">Not known</option>
                {flats.map((u) => <option key={u.code} value={u.code}>{u.label}</option>)}
              </select>
            </Field>
          )}
          {type === "standard" && unit === "CUSTOM" && (
            <Field id={id("custom")} label="Label" required hint="e.g. Duplex, Price range (max 60 characters).">
              <input id={id("custom")} name="customLabel" defaultValue={defaults?.customLabel ?? ""} maxLength={60} className={inputCls} aria-describedby={hintId(id("custom"))} />
            </Field>
          )}
        </>
      )}
    </>
  );
}

function SizePriceFields({ c }: { c?: ConfigView }) {
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  return (
    <>
      <Field id={id("cmin")} label="Carpet from (sq ft)">
        <input id={id("cmin")} name="carpetMin" inputMode="decimal" defaultValue={c?.carpetMin ?? ""} placeholder="650" className={`${inputCls} tabular-nums`} />
      </Field>
      <Field id={id("cmax")} label="Carpet to (sq ft)" hint="Leave blank for a single size.">
        <input id={id("cmax")} name="carpetMax" inputMode="decimal" defaultValue={c?.carpetMax ?? ""} placeholder="720" className={`${inputCls} tabular-nums`} aria-describedby={hintId(id("cmax"))} />
      </Field>
      <Field id={id("units")} label="Units available" hint="Optional, from the site.">
        <input id={id("units")} name="unitsAvailable" inputMode="numeric" defaultValue={c?.unitsAvailable ?? ""} className={`${inputCls} tabular-nums`} aria-describedby={hintId(id("units"))} />
      </Field>
      <Field id={id("ask")} label="Builder asking price (₹)" hint="Shown on the public page. e.g. 1,10,00,000 or 1.1 Cr.">
        <input id={id("ask")} name="askingPrice" inputMode="decimal" defaultValue={formatRupees(c?.askingPrice)} placeholder="1,10,00,000" className={`${inputCls} tabular-nums`} aria-describedby={hintId(id("ask"))} />
      </Field>
      <Field id={id("sell")} label="Sellable price (₹, optional)" hint="Staff only: never shown to the public.">
        <input id={id("sell")} name="sellablePrice" inputMode="decimal" defaultValue={formatRupees(c?.sellablePrice)} placeholder="1,01,00,000" className={`${inputCls} tabular-nums`} aria-describedby={hintId(id("sell"))} />
      </Field>
      <Field id={id("src")} label="Source" required hint={`Price sheet, brochure or a dated site visit. ${TRACEABLE}`}>
        <input id={id("src")} name="sourceRef" defaultValue={c?.sourceRef ?? ""} placeholder="e.g. Site visit, sales office, 16 Dec 2026" required minLength={5} className={inputCls} aria-describedby={hintId(id("src"))} />
      </Field>
      <Field id={id("notes")} label="Notes" hint="Optional: floor rise, view, parking included…">
        <input id={id("notes")} name="notes" maxLength={300} defaultValue={c?.notes ?? ""} className={inputCls} aria-describedby={hintId(id("notes"))} />
      </Field>
    </>
  );
}

export type ConfigView = {
  id: number; label: string; carpetMin: number | null; carpetMax: number | null; askingPrice: number | null; sellablePrice: number | null; sourceRef: string | null; confidence: string;
  structure: StructuredConfig; unitsAvailable: number | null; notes: string | null;
};

export function ConfigForm({ projectId }: { projectId: number }) {
  const [s, action] = useActionState(addConfigAction, {});
  return (
    <form action={action} className="space-y-4 rounded-md border border-line bg-surface-2 p-4" data-config-form>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-semibold text-ink">Add a configuration</h3>
        <RequiredNote />
      </div>
      <input type="hidden" name="projectId" value={projectId} />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <ConfigTypeFields />
        <SizePriceFields />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className={checkboxLabelCls}>
          <input type="checkbox" name="verified" className={checkboxCls} /> Verified (official document from developer or registry)
        </label>
        <SubmitButton pendingLabel="Adding…" icon={<Plus size={20} aria-hidden />}>Add</SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}


/** Edit an existing configuration row (older free-text rows open as "Other (type a label)"). */
export function EditConfig({ projectId, c }: { projectId: number; c: ConfigView }) {
  const [s, action] = useActionState(editConfigAction, {});
  return (
    <details className="w-full min-w-72 text-left [&[open]]:rounded-md [&[open]]:border [&[open]]:border-line">
      <summary className="tap inline-flex cursor-pointer list-none items-center gap-1.5 rounded-md border border-line-strong/80 bg-surface px-3 text-xs font-semibold text-ink shadow-xs hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
        <PencilSimple size={16} aria-hidden />
        Edit<span className="sr-only"> {c.label} size and price</span>
      </summary>
      <form action={action} className="space-y-3 border-t border-line p-3">
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="configId" value={c.id} />
        <div className="grid gap-3 sm:grid-cols-2">
          <ConfigTypeFields defaults={c.structure} />
          <SizePriceFields c={c} />
        </div>
        <label className={checkboxLabelCls}>
          <input type="checkbox" name="verified" defaultChecked={c.confidence === "verified"} className={checkboxCls} /> Verified (official document)
        </label>
        <SubmitButton variant="secondary" size="sm" pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>
          Save<span className="sr-only"> {c.label}</span>
        </SubmitButton>
        <FormMessage ok={s.ok} message={s.message} />
      </form>
    </details>
  );
}

export function RemoveConfig({ projectId, configId, label }: { projectId: number; configId: number; label: string }) {
  const [s, action] = useActionState(removeConfigAction, {});
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="configId" value={configId} />
      <SubmitButton
        variant="danger"
        size="sm"
        pendingLabel="Removing…"
        icon={<Trash size={16} aria-hidden />}
        confirm={`Remove the “${label}” configuration? Its sizes and prices disappear from the public page.`}
      >
        Remove<span className="sr-only"> {label}</span>
      </SubmitButton>
      {s.ok === false && <FormMessage ok={false} message={s.message} />}
    </form>
  );
}

/* ---------- Media ---------- */
function RightsFields({ defaults }: { defaults?: { rights?: string; rightsHolder?: string | null; attribution?: string | null; evidenceUrl?: string | null } }) {
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  return (
    <>
      <Field id={id("rights")} label="Display rights" required hint="“Unknown” and “Link only” media is stored but never shown publicly.">
        <select id={id("rights")} name="rights" defaultValue={defaults?.rights ?? "unknown"} className={inputCls} aria-describedby={hintId(id("rights"))}>
          {RIGHTS.map((r) => <option key={r} value={r}>{RIGHTS_LABEL[r]}</option>)}
        </select>
      </Field>
      <Field id={id("holder")} label="Rights holder">
        <input id={id("holder")} name="rightsHolder" defaultValue={defaults?.rightsHolder ?? ""} placeholder="e.g. developer name" className={inputCls} />
      </Field>
      <Field id={id("attr")} label="Credit line">
        <input id={id("attr")} name="attribution" defaultValue={defaults?.attribution ?? ""} placeholder="Shown with the media" className={inputCls} />
      </Field>
      <Field id={id("evidence")} label="Permission / licence evidence" hint="URL or document reference. Needed before media can be shown publicly.">
        <input id={id("evidence")} name="evidenceUrl" defaultValue={defaults?.evidenceUrl ?? ""} placeholder="https://… or email of 2026-11-16" className={inputCls} aria-describedby={hintId(id("evidence"))} />
      </Field>
    </>
  );
}

/** Official YouTube video link (files, photos and camera capture: components/field/MediaUploader). */
export function MediaForm({ projectId }: { projectId: number }) {
  const [s, action] = useActionState(addMediaAction, {});
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  return (
    <form action={action} className="space-y-4 rounded-md border border-line bg-surface-2 p-4" aria-labelledby={id("title")}>
      <h3 id={id("title")} className="text-base font-semibold text-ink">Add an official YouTube video</h3>
      <input type="hidden" name="projectId" value={projectId} />
      <input type="hidden" name="rights" value="platform_embed" />
      <input type="hidden" name="role" value="gallery" />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={id("video")} label="YouTube link" hint="Use the developer's own channel.">
          <input id={id("video")} name="videoUrl" type="url" required placeholder="https://www.youtube.com/watch?v=…" className={inputCls} aria-describedby={hintId(id("video"))} />
        </Field>
        <Field id={id("holder")} label="Channel / rights holder" required>
          <input id={id("holder")} name="rightsHolder" required placeholder="e.g. developer name" className={inputCls} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <SubmitButton pendingLabel="Adding…" icon={<YoutubeLogo size={20} aria-hidden />}>Add video link</SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

export function MediaRightsForm({ projectId, m }: { projectId: number; m: { id: number; rights: string; rights_holder: string | null; attribution: string | null } }) {
  const [s, action] = useActionState(mediaRightsAction, {});
  const [rs, removeAction] = useActionState(removeMediaAction, {});
  return (
    <div className="space-y-2">
      <details className="group rounded-md border border-line">
        <summary className="tap flex items-center gap-1.5 rounded-md px-3 py-2 text-sm font-medium text-ink hover:bg-surface-2">
          <LinkIcon size={16} aria-hidden className="text-ink-3" />
          Edit rights
        </summary>
        <form action={action} className="space-y-3 border-t border-line p-3">
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="mediaId" value={m.id} />
          <RightsFields defaults={{ rights: m.rights, rightsHolder: m.rights_holder, attribution: m.attribution }} />
          <SubmitButton variant="secondary" size="sm" pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>Update rights</SubmitButton>
          <FormMessage ok={s.ok} message={s.message} />
        </form>
      </details>
      <form action={removeAction}>
        <input type="hidden" name="projectId" value={projectId} />
        <input type="hidden" name="mediaId" value={m.id} />
        <SubmitButton
          variant="danger"
          size="sm"
          pendingLabel="Removing…"
          icon={<Trash size={16} aria-hidden />}
          confirm="Remove this media item from the project? This cannot be undone."
        >
          Remove<span className="sr-only"> media item {m.id}</span>
        </SubmitButton>
        <FormMessage ok={rs.ok} message={rs.message} className="mt-1" />
      </form>
    </div>
  );
}

/* ---------- Registrations ---------- */
export function GroupForm({ projectId }: { projectId: number }) {
  const [s, action, pending] = useActionState(groupAction, {});
  const [op, setOp] = useState<"attach" | "detach">("attach");
  const uid = useId();
  const rid = `${uid}-rera`;
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="projectId" value={projectId} />
      <Field id={rid} label="RERA ID of another phase" required hint="Attach adds that registration to this project as a phase. Detach moves it back to its own project.">
        <input id={rid} name="reraId" required placeholder="P51700012345" className={`${inputCls} max-w-xs font-mono`} aria-describedby={hintId(rid)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <button name="op" value="attach" disabled={pending} onClick={() => setOp("attach")} className={btn({ variant: "primary" })}>
          <Plus size={20} aria-hidden />
          {pending && op === "attach" ? "Attaching…" : "Attach as phase"}
        </button>
        <button
          name="op"
          value="detach"
          disabled={pending}
          onClick={(e) => {
            if (!window.confirm("Detach this registration from the project?")) { e.preventDefault(); return; }
            setOp("detach");
          }}
          className={btn({ variant: "secondary" })}
        >
          <X size={20} aria-hidden />
          {pending && op === "detach" ? "Detaching…" : "Detach"}
        </button>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}
