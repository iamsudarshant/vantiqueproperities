"use client";

import { useActionState, useId, useState } from "react";
import { Field, FormMessage, hintId, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { tableCls, tbodyCls, tdCls, thCls } from "@/components/admin/Page";
import { FloppyDisk, Plus, Trash, UploadSimple, Warning } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";
import {
  removeDocumentAction, saveDetailsAction, saveRowsAction, uploadDocumentAction, type CaptureState,
} from "./actions";
import { CONFIDENCE_OPTIONS, DETAIL_GROUPS, ROW_SECTIONS_CONFIG, toFormValue, type FieldDef, type RowSectionKey } from "./fields";

const SQM_TO_SQFT = 10.7639;
const fmtSqft = (sqm: string) => {
  const n = Number(String(sqm).replace(/[, ]/g, ""));
  return sqm.trim() && Number.isFinite(n) ? `≈ ${(Math.round(n * SQM_TO_SQFT * 100) / 100).toLocaleString("en-IN")} sq ft` : "";
};

/* ---------- Shared: source fields + result message ---------- */
function SourceFields({ section }: { section: string }) {
  const uid = useId();
  const noteId = `${uid}-note`, urlId = `${uid}-url`, confId = `${uid}-conf`;
  return (
    <fieldset className="grid gap-3 rounded-md border border-line bg-surface-2 p-3 md:grid-cols-[2fr_1.4fr_1.4fr]">
      <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-ink-2">Source for this {section}</legend>
      <Field id={noteId} label="Source note" required hint="What you looked at and when, e.g. “MahaRERA page, Building details tab, viewed 17/11/2026”.">
        <input id={noteId} name="sourceNote" required minLength={5} maxLength={1000} className={inputCls} aria-describedby={hintId(noteId)} />
      </Field>
      <Field id={urlId} label="Official page URL" hint="Optional. Paste the MahaRERA URL if the browser shows one.">
        <input id={urlId} name="sourceUrl" type="url" inputMode="url" maxLength={1000} placeholder="https://maharerait.maharashtra.gov.in/…" className={inputCls} aria-describedby={hintId(urlId)} />
      </Field>
      <Field id={confId} label="Confidence">
        <select id={confId} name="confidence" defaultValue="0.9" className={inputCls}>
          {CONFIDENCE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </Field>
    </fieldset>
  );
}

function Result({ s }: { s: CaptureState }) {
  return (
    <div className="space-y-2">
      <FormMessage ok={s.ok} message={s.message} />
      {!!s.errors?.length && (
        <ul className="list-disc space-y-0.5 pl-6 text-sm text-danger">{s.errors.map((e) => <li key={e}>{e}</li>)}</ul>
      )}
      {!!s.warnings?.length && (
        <div className="rounded-md border border-indicative/30 bg-indicative-soft p-3 text-sm text-indicative-strong">
          <p className="flex items-center gap-1.5 font-semibold"><Warning size={16} aria-hidden />Check these</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-6">{s.warnings.map((w) => <li key={w}>{w}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

/* ---------- Project details ---------- */
function DetailInput({ def, value, onChange, id }: { def: FieldDef; value: string; onChange: (v: string) => void; id: string }) {
  const describedBy = def.hint ? hintId(id) : undefined;
  if (def.type === "bool") {
    return (
      <select id={id} name={def.name} value={value} onChange={(e) => onChange(e.target.value)} className={inputCls} aria-describedby={describedBy}>
        <option value="">Not captured</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </select>
    );
  }
  return (
    <input
      id={id}
      name={def.name}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      type={def.type === "date" ? "date" : "text"}
      inputMode={def.type === "int" ? "numeric" : def.type === "dec" ? "decimal" : undefined}
      className={inputCls}
      aria-describedby={describedBy}
    />
  );
}

export function DetailsForm({ reraId, values }: { reraId: string; values: Record<string, unknown> | null }) {
  const [s, action] = useActionState(saveDetailsAction, {});
  const uid = useId();
  const [vals, setVals] = useState<Record<string, string>>(() =>
    Object.fromEntries(DETAIL_GROUPS.flatMap((g) => g.fields).map((f) => [f.name, toFormValue(f, values?.[f.name])])),
  );
  return (
    <form action={action} className="space-y-5">
      <input type="hidden" name="reraId" value={reraId} />
      <RequiredNote />
      {DETAIL_GROUPS.map((g) => (
        <fieldset key={g.title} className="space-y-3">
          <legend className="text-sm font-semibold text-ink">{g.title}</legend>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {g.fields.map((f) => {
              const id = `${uid}-${f.name}`;
              const sqft = f.name.endsWith("_sqm") ? fmtSqft(vals[f.name] ?? "") : "";
              return (
                <Field key={f.name} id={id} label={f.label} hint={f.hint} className={f.wide ? "sm:col-span-2 xl:col-span-3" : ""}>
                  <DetailInput def={f} id={id} value={vals[f.name] ?? ""} onChange={(v) => setVals((p) => ({ ...p, [f.name]: v }))} />
                  {sqft && <p className="mt-1 text-xs tabular-nums text-ink-3">{sqft}</p>}
                </Field>
              );
            })}
          </div>
        </fieldset>
      ))}
      <p className="text-xs text-ink-3">An empty field is saved as “not captured” (the previous value is kept in history).</p>
      <SourceFields section="section" />
      <div className="flex justify-end">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>Save project details</SubmitButton>
      </div>
      <Result s={s} />
    </form>
  );
}

/* ---------- Row tables (buildings, unit types, parking, professionals, agents) ---------- */
type Row = Record<string, string> & { _key: string };
let keySeq = 0;
const newKey = () => `r${++keySeq}`;

export function RowsEditor({ reraId, section, initialRows }: { reraId: string; section: RowSectionKey; initialRows: Record<string, unknown>[] }) {
  const cfg = ROW_SECTIONS_CONFIG[section];
  const columns: readonly FieldDef[] = cfg.columns;
  const [s, action] = useActionState(saveRowsAction, {});
  const blank = (): Row => ({ _key: newKey(), id: "", ...Object.fromEntries(columns.map((c) => [c.name, ""])) });
  const [rows, setRows] = useState<Row[]>(() =>
    initialRows.length
      ? initialRows.map((r) => ({ _key: newKey(), id: String(r.id ?? ""), ...Object.fromEntries(columns.map((c) => [c.name, toFormValue(c, r[c.name])])) }))
      : [blank()],
  );
  const set = (key: string, name: string, v: string) => setRows((p) => p.map((r) => (r._key === key ? { ...r, [name]: v } : r)));
  const payload = JSON.stringify(rows.map(({ _key, ...r }) => { void _key; return r; }));
  const isUnits = section === "unitTypes";

  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="reraId" value={reraId} />
      <input type="hidden" name="section" value={section} />
      <input type="hidden" name="rows" value={payload} />
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className={tableCls}>
          <caption className="sr-only">{cfg.title} (editable)</caption>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.name} scope="col" className={thCls}>{c.label}{c.required && <span aria-hidden className="text-danger"> *</span>}</th>
              ))}
              {isUnits && <th scope="col" className={thCls}>Carpet (sq ft)</th>}
              {isUnits && <th scope="col" className={thCls}>Available</th>}
              <th scope="col" className={thCls}><span className="sr-only">Remove</span></th>
            </tr>
          </thead>
          <tbody className={tbodyCls}>
            {rows.map((r, i) => {
              const total = Number(r.total_units), booked = Number(r.booked_units);
              const available = r.total_units && r.booked_units && Number.isFinite(total) && Number.isFinite(booked) ? total - booked : null;
              return (
                <tr key={r._key}>
                  {columns.map((c) => (
                    <td key={c.name} className={`${tdCls} min-w-28`}>
                      {c.type === "select" ? (
                        <select aria-label={`${c.label}, row ${i + 1}`} value={r[c.name]} onChange={(e) => set(r._key, c.name, e.target.value)} className={inputCls}>
                          <option value="">Choose…</option>
                          {c.options?.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      ) : (
                        <input
                          aria-label={`${c.label}, row ${i + 1}`}
                          value={r[c.name]}
                          onChange={(e) => set(r._key, c.name, e.target.value)}
                          inputMode={c.type === "int" ? "numeric" : c.type === "dec" ? "decimal" : undefined}
                          className={`${inputCls} ${c.type === "text" ? "min-w-40" : "w-24 tabular-nums"}`}
                        />
                      )}
                    </td>
                  ))}
                  {isUnits && <td className={`${tdCls} whitespace-nowrap tabular-nums text-ink-2`}>{fmtSqft(r.carpet_area_sqm).replace("≈ ", "").replace(" sq ft", "") || "–"}</td>}
                  {isUnits && (
                    <td className={`${tdCls} tabular-nums ${available != null && available < 0 ? "font-semibold text-danger" : "text-ink-2"}`}>
                      {available == null ? "–" : available < 0 ? `${available} (booked > total)` : available}
                    </td>
                  )}
                  <td className={tdCls}>
                    <button
                      type="button"
                      onClick={() => setRows((p) => (p.length === 1 ? [blank()] : p.filter((x) => x._key !== r._key)))}
                      className={btn({ variant: "ghost", size: "sm" })}
                      aria-label={`Remove row ${i + 1}`}
                    >
                      <Trash size={16} aria-hidden />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <button type="button" onClick={() => setRows((p) => [...p, blank()])} className={btn({ variant: "secondary", size: "sm" })}>
        <Plus size={16} aria-hidden />Add row
      </button>
      <p className="text-xs text-ink-3">Saving replaces this whole table: removed rows are deleted (their values stay in history). Blank rows are ignored.</p>
      <SourceFields section="table" />
      <div className="flex justify-end">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>Save {cfg.title.toLowerCase()}</SubmitButton>
      </div>
      <Result s={s} />
    </form>
  );
}

/* ---------- Documents ---------- */
export function DocumentForm({ reraId, categories }: { reraId: string; categories: [string, string][] }) {
  const [s, action] = useActionState(uploadDocumentAction, {});
  const uid = useId();
  const ids = { file: `${uid}-file`, cat: `${uid}-cat`, name: `${uid}-name`, on: `${uid}-on` };
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="reraId" value={reraId} />
      <div className="grid gap-3 md:grid-cols-2">
        <Field id={ids.file} label="PDF file" hint="Downloaded by you from the MahaRERA page. PDF only, max 25 MB. Leave empty to index the document without a file.">
          <input id={ids.file} name="file" type="file" accept="application/pdf,.pdf" className={inputCls} aria-describedby={hintId(ids.file)} />
        </Field>
        <Field id={ids.cat} label="Category" required>
          <select id={ids.cat} name="category" required defaultValue="" className={inputCls}>
            <option value="" disabled>Choose…</option>
            {categories.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <Field id={ids.name} label="Document name" required hint="As listed on the MahaRERA page.">
          <input id={ids.name} name="docName" required minLength={2} maxLength={300} className={inputCls} aria-describedby={hintId(ids.name)} />
        </Field>
        <Field id={ids.on} label="Uploaded on (MahaRERA)">
          <input id={ids.on} name="uploadedOn" type="date" className={inputCls} />
        </Field>
      </div>
      <SourceFields section="document" />
      <div className="flex justify-end">
        <SubmitButton pendingLabel="Uploading and reading…" icon={<UploadSimple size={16} aria-hidden />}>Add document</SubmitButton>
      </div>
      <Result s={s} />
    </form>
  );
}

export function RemoveDocument({ reraId, docId, name }: { reraId: string; docId: number; name: string }) {
  const [s, action] = useActionState(removeDocumentAction, {});
  const uid = useId();
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="reraId" value={reraId} />
      <input type="hidden" name="docId" value={docId} />
      <div>
        <label htmlFor={`${uid}-reason`} className="sr-only">Reason for removing {name}</label>
        <input id={`${uid}-reason`} name="reason" required minLength={5} placeholder="Reason" className={`${inputCls} h-8 w-40 py-1 text-xs`} />
      </div>
      <SubmitButton variant="danger" size="sm" pendingLabel="Removing…" icon={<Trash size={16} aria-hidden />} confirm={`Remove “${name}” from this project? The stored file and history are kept.`}>
        Remove<span className="sr-only"> {name}</span>
      </SubmitButton>
      <FormMessage ok={s.ok} message={s.message} className="w-full" />
    </form>
  );
}
