"use client";

/**
 * Full record editor for Admin → Projects → [id] (owner request 2026-11-18): every value shown on the public project page
 * can be corrected here. Forms render from lib/project-edit/specs; the server re-validates everything.
 * Forms submit through onSubmit + startTransition so typed values survive a validation error (no auto-reset).
 */
import { startTransition, useActionState, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Badge } from "@/components/admin/Page";
import { FormMessage, hintId, RequiredMark, RequiredNote } from "@/components/admin/Field";
import { ArrowCounterClockwise, FloppyDisk, PencilSimple, Plus, Trash, X } from "@/components/icons";
import { btn, inputCls, labelCls } from "@/components/ui";
import {
  display, GROUPS, inputName, REVIEW_OPTIONS, ROWS, type FieldErrors, type FieldSpec, type GroupKey, type RowKey,
} from "@/lib/project-edit/specs";
import { deleteRowAction, reviewStatusAction, saveGroupAction, saveRowAction, type EditState } from "./record-actions";

const errId = (id: string) => `${id}-error`;
const checkboxLabelCls = "tap flex items-center gap-2 text-sm text-ink-2";
const checkboxCls = "h-4 w-4 rounded border-line-strong accent-accent";
const summaryCls = "tap flex h-11 w-fit min-w-11 cursor-pointer list-none items-center gap-1.5 rounded-md border border-line-strong/80 bg-surface px-3 text-sm font-semibold text-ink shadow-xs hover:border-accent/60 hover:bg-surface-2 [&::-webkit-details-marker]:hidden";

type Ctx = { projectId: number; reraId: string };

/** Submit through a transition (keeps typed values on error), focus the first invalid field, run onDone on success. */
function useEditForm(action: (s: EditState, f: FormData) => Promise<EditState>, onDone?: (form: HTMLFormElement | null) => void) {
  const [state, run, pending] = useActionState(action, {});
  const ref = useRef<HTMLFormElement>(null);
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => run(fd));
  };
  useEffect(() => {
    if (!state.at) return;
    if (state.ok) onDone?.(ref.current);
    else ref.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per server reply
  }, [state.at]);
  return { state, pending, ref, onSubmit };
}

function Envelope({ ctx, children }: { ctx: Ctx; children?: ReactNode }) {
  return (
    <>
      <input type="hidden" name="projectId" value={ctx.projectId} />
      <input type="hidden" name="reraId" value={ctx.reraId} />
      {children}
    </>
  );
}

/** One labelled control with hint and the error right under it. */
function SpecField({ f, uid, value, error, held }: { f: FieldSpec; uid: string; value: string; error?: string; held?: boolean }) {
  const id = `${uid}-${f.col}`;
  const described = [f.hint ? hintId(id) : null, error ? errId(id) : null].filter(Boolean).join(" ") || undefined;
  const common = { id, name: inputName(f.col), defaultValue: value, "aria-invalid": error ? true : undefined, "aria-describedby": described, "aria-required": f.required || undefined };
  let control: ReactNode;
  if (f.type === "textarea") control = <textarea {...common} rows={3} maxLength={f.max} className={inputCls} />;
  else if (f.type === "bool") {
    control = (
      <select {...common} className={inputCls}>
        <option value="">Not stated</option>
        <option value="1">Yes</option>
        <option value="0">No</option>
      </select>
    );
  } else if (f.type === "enum") {
    control = (
      <select {...common} className={inputCls}>
        {!f.required || !value ? <option value="">{f.required ? "Choose…" : "Not set"}</option> : null}
        {f.options?.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    );
  } else {
    const numeric = f.type === "int" || f.type === "decimal";
    control = (
      <input
        {...common}
        type={f.type === "date" ? "date" : f.type === "url" ? "url" : "text"}
        inputMode={numeric ? (f.type === "int" ? "numeric" : "decimal") : undefined}
        maxLength={f.type === "text" ? f.max : undefined}
        className={`${inputCls}${numeric ? " tabular-nums" : ""}`}
      />
    );
  }
  return (
    <div className={f.wide || f.type === "textarea" ? "sm:col-span-2 lg:col-span-3" : ""}>
      <div className="flex flex-wrap items-baseline gap-x-1.5">
        <label htmlFor={id} className={labelCls}>{f.label}</label>
        {f.required && <RequiredMark />}
        {held && <span className="text-xs font-medium text-accent-strong">(team edit)</span>}
      </div>
      <div className="mt-1">{control}</div>
      {f.hint && <p id={hintId(id)} className="mt-1 text-xs text-ink-3">{f.hint}</p>}
      {error && <p id={errId(id)} className="mt-1 text-sm text-danger">{error}</p>}
    </div>
  );
}

/** Source note (required: every value must be traceable) + verified checkbox. */
function SourceFields({ uid, error, label = "Source / evidence", hint = "URL, document or dated check, e.g. MahaRERA page viewed 18/11/2026.", verified = true }: { uid: string; error?: string; label?: string; hint?: string; verified?: boolean }) {
  const id = `${uid}-source`;
  return (
    <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
      <div>
        <div className="flex items-baseline gap-1">
          <label htmlFor={id} className={labelCls}>{label}</label>
          <RequiredMark />
        </div>
        <input
          id={id}
          name="sourceNote"
          required
          minLength={5}
          maxLength={1000}
          className={`${inputCls} mt-1`}
          aria-invalid={error ? true : undefined}
          aria-describedby={[hintId(id), error ? errId(id) : null].filter(Boolean).join(" ")}
        />
        <p id={hintId(id)} className="mt-1 text-xs text-ink-3">{hint}</p>
        {error && <p id={errId(id)} className="mt-1 text-sm text-danger">{error}</p>}
      </div>
      {verified && (
        <label className={checkboxLabelCls}>
          <input type="checkbox" name="verified" className={checkboxCls} /> Verified with evidence
        </label>
      )}
    </div>
  );
}

function SaveButton({ pending, children, pendingLabel = "Saving…", variant = "primary" as const }: { pending: boolean; children: ReactNode; pendingLabel?: string; variant?: "primary" | "secondary" }) {
  return (
    <button type="submit" disabled={pending} aria-disabled={pending || undefined} className={btn({ variant })}>
      {!pending && <FloppyDisk size={20} aria-hidden />}
      {pending ? pendingLabel : children}
    </button>
  );
}

const fieldErr = (errors: FieldErrors | undefined, col: string) => errors?.[col];

/* ------------------------------------------------------------------ scalar sections */

export function GroupEditor({ ctx, group, defaults, held = [] }: { ctx: Ctx; group: GroupKey; defaults: Record<string, string>; held?: string[] }) {
  const spec = GROUPS[group];
  const uid = useId();
  const { state, pending, ref, onSubmit } = useEditForm(saveGroupAction);
  return (
    <form ref={ref} onSubmit={onSubmit} noValidate className="space-y-4" data-edit-group={group} aria-labelledby={`${uid}-title`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 id={`${uid}-title`} className="text-base font-semibold text-ink">{spec.title}</h3>
          {"description" in spec && spec.description && <p className="mt-0.5 text-sm text-ink-2">{spec.description}</p>}
        </div>
        <RequiredNote />
      </div>
      <Envelope ctx={ctx}><input type="hidden" name="group" value={group} /></Envelope>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {spec.fields.map((f: FieldSpec) => (
          <SpecField key={f.col} f={f} uid={uid} value={defaults[f.col] ?? ""} error={fieldErr(state.errors, f.col)} held={held.includes(f.col)} />
        ))}
      </div>
      <SourceFields uid={uid} error={fieldErr(state.errors, "sourceNote")} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FormMessage ok={state.ok} message={state.message} />
        <SaveButton pending={pending}>Save<span className="sr-only"> {spec.title}</span></SaveButton>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------ row sections */

export type RowView = { id: number; defaults: Record<string, string>; held: boolean; devLevel?: boolean };

function rowTitle(key: RowKey, d: Record<string, string>) {
  const spec = ROWS[key];
  const parts = spec.titleCols.map((c) => {
    const f = spec.fields.find((x) => x.col === c) as FieldSpec | undefined;
    return f ? display(f, d[c]) : null;
  }).filter(Boolean);
  return parts.join(" · ") || `${spec.singular} without a name`;
}

function RowForm({ ctx, rowKey, row, onDone, submitLabel }: { ctx: Ctx; rowKey: RowKey; row?: RowView; onDone?: () => void; submitLabel: string }) {
  const spec = ROWS[rowKey];
  const uid = useId();
  const { state, pending, ref, onSubmit } = useEditForm(saveRowAction, (form) => {
    if (!row) form?.reset();
    onDone?.();
  });
  return (
    <form ref={ref} onSubmit={onSubmit} noValidate className="space-y-4 border-t border-line p-3 sm:p-4">
      <Envelope ctx={ctx}>
        <input type="hidden" name="rowKey" value={rowKey} />
        {row && <input type="hidden" name="rowId" value={row.id} />}
      </Envelope>
      {row?.devLevel && <p className="rounded-md bg-indicative-soft px-3 py-2 text-sm text-indicative-strong">Recorded against the promoter, not only this registration: a change shows on all its projects.</p>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {spec.fields.map((f: FieldSpec) => (
          <SpecField key={f.col} f={f} uid={uid} value={row?.defaults[f.col] ?? (f.col === "review_status" ? "accepted" : "")} error={fieldErr(state.errors, f.col)} />
        ))}
      </div>
      <SourceFields uid={uid} error={fieldErr(state.errors, "sourceNote")} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <FormMessage ok={state.ok} message={state.message} />
        <SaveButton pending={pending}>{submitLabel}</SaveButton>
      </div>
    </form>
  );
}

/** Remove with an explicit confirm step (reason required). Litigation rows are marked rejected, not deleted. */
function RemoveRow({ ctx, rowKey, row, title }: { ctx: Ctx; rowKey: RowKey; row: RowView; title: string }) {
  const spec = ROWS[rowKey];
  const soft = "softDelete" in spec && spec.softDelete;
  const [asking, setAsking] = useState(false);
  const uid = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const openRef = useRef<HTMLButtonElement>(null);
  const { state, pending, ref, onSubmit } = useEditForm(deleteRowAction, () => setAsking(false));
  useEffect(() => {
    if (asking) confirmRef.current?.closest("form")?.querySelector<HTMLInputElement>("input[name=sourceNote]")?.focus();
  }, [asking]);
  if (soft && row.defaults.review_status === "rejected") return null;
  return (
    <div className="space-y-2">
      {!asking ? (
        <button ref={openRef} type="button" onClick={() => setAsking(true)} className={btn({ variant: "danger" })}>
          <Trash size={20} aria-hidden />
          Remove…<span className="sr-only"> {spec.singular} {title}</span>
        </button>
      ) : (
        <form ref={ref} onSubmit={onSubmit} noValidate className="space-y-3 rounded-md border border-danger/30 bg-danger-soft/40 p-3" data-confirm-remove>
          <Envelope ctx={ctx}>
            <input type="hidden" name="rowKey" value={rowKey} />
            <input type="hidden" name="rowId" value={row.id} />
            <input type="hidden" name="confirmed" value="yes" />
          </Envelope>
          <p className="text-sm font-medium text-ink">
            {soft ? `Mark “${title}” as removed? It is hidden from the public page and can be restored by changing its review status.` : `Remove “${title}”? It disappears from the public page; the removed values are kept in the audit log.`}
          </p>
          <SourceFields uid={uid} error={fieldErr(state.errors, "sourceNote")} label="Reason / evidence" hint="Why it is wrong or no longer applies (kept in the audit log)." verified={false} />
          <div className="flex flex-wrap gap-2">
            <button ref={confirmRef} type="submit" disabled={pending} className={btn({ variant: "danger" })}>
              <Trash size={20} aria-hidden />
              {pending ? "Removing…" : "Confirm removal"}
            </button>
            <button type="button" onClick={() => { setAsking(false); requestAnimationFrame(() => openRef.current?.focus()); }} className={btn({ variant: "secondary" })}>
              <X size={20} aria-hidden />
              Cancel
            </button>
          </div>
          <FormMessage ok={state.ok} message={state.message} />
        </form>
      )}
      {!asking && state.ok === false && <FormMessage ok={false} message={state.message} />}
    </div>
  );
}

const REVIEW_TONE: Record<string, "verified" | "indicative" | "neutral"> = { accepted: "verified", pending: "indicative", rejected: "neutral" };
const REVIEW_LABEL: Record<string, string> = { accepted: "Accepted · public", pending: "Pending · hidden", rejected: "Rejected · hidden" };

export function ReviewBadge({ status }: { status: string }) {
  return <Badge tone={REVIEW_TONE[status] ?? "neutral"}>{REVIEW_LABEL[status] ?? status}</Badge>;
}

export function RowsEditor({ ctx, rowKey, rows }: { ctx: Ctx; rowKey: RowKey; rows: RowView[] }) {
  const spec = ROWS[rowKey];
  const addRef = useRef<HTMLDetailsElement>(null);
  return (
    <div className="space-y-3" data-row-editor={rowKey}>
      <div>
        <h3 className="text-base font-semibold text-ink">{spec.title} <span className="font-normal text-ink-3">({rows.length})</span></h3>
        {"description" in spec && spec.description && <p className="mt-0.5 text-sm text-ink-2">{spec.description}</p>}
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-ink-2">None on file. The public page shows “Not available” until a row is added.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => {
            const title = rowTitle(rowKey, r.defaults);
            const facts = spec.fields
              .filter((f: FieldSpec) => !spec.titleCols.includes(f.col as never) && f.col !== "review_status")
              .map((f: FieldSpec) => [f.label, display(f, r.defaults[f.col])] as const)
              .filter(([, v]) => v != null);
            return (
              <li key={r.id} className="rounded-lg border border-line bg-surface" data-row-id={r.id}>
                <div className="space-y-2 p-3 sm:p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-medium text-ink wrap-anywhere">{title}</p>
                    {r.defaults.review_status && <ReviewBadge status={r.defaults.review_status} />}
                    {r.held && <Badge tone="accent">Team edit</Badge>}
                    {r.devLevel && <Badge tone="info">Promoter-level</Badge>}
                  </div>
                  {facts.length > 0 && (
                    <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
                      {facts.map(([l, v]) => (
                        <div key={l} className="min-w-0">
                          <dt className="text-xs text-ink-2">{l}</dt>
                          <dd className="wrap-anywhere text-ink">{v}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                  <div className="flex flex-wrap items-start gap-2 pt-1">
                    <details className="rounded-md [&[open]]:w-full [&[open]]:border [&[open]]:border-line">
                      <summary className={summaryCls}>
                        <PencilSimple size={20} aria-hidden />
                        Edit<span className="sr-only"> {spec.singular} {title}</span>
                      </summary>
                      <RowForm ctx={ctx} rowKey={rowKey} row={r} submitLabel={`Save ${spec.singular}`} />
                    </details>
                    <RemoveRow ctx={ctx} rowKey={rowKey} row={r} title={title} />
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <details ref={addRef} className="rounded-md border border-dashed border-line-strong p-2">
        <summary className={summaryCls}>
          <Plus size={20} aria-hidden />
          Add {spec.singular}
        </summary>
        <RowForm ctx={ctx} rowKey={rowKey} submitLabel={`Add ${spec.singular}`} onDone={() => { if (addRef.current) addRef.current.open = false; }} />
      </details>
    </div>
  );
}

/* ------------------------------------------------------------------ review status (cases / findings) */

export function ReviewForm({ ctx, kind, id, status, label }: { ctx: Ctx; kind: "litigation" | "finding"; id: number; status: string; label: string }) {
  const uid = useId();
  const { state, pending, ref, onSubmit } = useEditForm(reviewStatusAction);
  const sid = `${uid}-status`;
  return (
    <details className="rounded-md [&[open]]:border [&[open]]:border-line">
      <summary className={summaryCls}>
        <ArrowCounterClockwise size={20} aria-hidden />
        Change review status<span className="sr-only"> for {label}</span>
      </summary>
      <form ref={ref} onSubmit={onSubmit} noValidate className="space-y-3 border-t border-line p-3">
        <Envelope ctx={ctx}>
          <input type="hidden" name="kind" value={kind} />
          <input type="hidden" name="id" value={id} />
        </Envelope>
        <div>
          <label htmlFor={sid} className={labelCls}>Review status</label>
          <select id={sid} name="status" defaultValue={status} className={`${inputCls} mt-1 max-w-sm`} aria-invalid={state.errors?.status ? true : undefined} aria-describedby={state.errors?.status ? errId(sid) : undefined}>
            {REVIEW_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          {state.errors?.status && <p id={errId(sid)} className="mt-1 text-sm text-danger">{state.errors.status}</p>}
        </div>
        <SourceFields uid={uid} error={fieldErr(state.errors, "sourceNote")} label="Reason / evidence" hint="Why this record is accepted, pending or rejected." />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FormMessage ok={state.ok} message={state.message} />
          <SaveButton pending={pending} variant="secondary">Save status</SaveButton>
        </div>
      </form>
    </details>
  );
}
