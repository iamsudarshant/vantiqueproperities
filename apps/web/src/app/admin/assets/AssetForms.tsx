"use client";

import { useActionState, type ReactNode } from "react";
import { Field, FormMessage, hintId } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { ArrowCounterClockwise, Check, FloppyDisk, MagnifyingGlass, Star, Trash, X } from "@/components/icons";
import { inputCls, type BtnVariant } from "@/components/ui";
import { approveAction, logoRunAction, reviewAction, typeAction, type FormState } from "./actions";

type Action = (s: FormState, f: FormData) => Promise<FormState>;

function ActionButton({
  action, fields, label, pendingLabel, variant = "secondary", icon, confirm,
}: {
  action: Action; fields: Record<string, string | number>; label: string; pendingLabel: string; variant?: BtnVariant; icon?: ReactNode; confirm?: string;
}) {
  const [state, formAction] = useActionState(action, {});
  return (
    <form action={formAction} className="space-y-1">
      {Object.entries(fields).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <SubmitButton size="sm" variant={variant} pendingLabel={pendingLabel} icon={icon} confirm={confirm}>{label}</SubmitButton>
      <FormMessage ok={state.ok} message={state.message} className="max-w-xs" />
    </form>
  );
}

/** Display approval: a note on the permission / terms, and an explicit confirmation. */
export function ApproveForm({ assetId, sourceLabel }: { assetId: number; sourceLabel: string }) {
  const [state, formAction] = useActionState(approveAction, {});
  const nid = `approve-note-${assetId}`;
  const cid = `approve-confirm-${assetId}`;
  if (state.ok) return <FormMessage ok message={state.message} />;
  return (
    <details className="group rounded-md border border-line bg-surface-2">
      <summary className="tap flex cursor-pointer list-none items-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold text-ink hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-accent">
        <Check size={16} aria-hidden className="text-verified" />
        Approve for display…
      </summary>
      <form action={formAction} className="space-y-2 border-t border-line p-3">
        <input type="hidden" name="assetId" value={assetId} />
        <Field id={nid} label="Permission or terms" required hint={`How do we know ${sourceLabel} allows us to republish this? E.g. “Written permission, email from marketing@… on 2026-11-10”.`}>
          <textarea id={nid} name="note" required minLength={10} maxLength={500} rows={2} aria-describedby={hintId(nid)} className={inputCls} />
        </Field>
        <div className="flex items-start gap-2">
          <input id={cid} name="confirm" value="yes" type="checkbox" required className="mt-1 h-4 w-4 accent-[var(--accent)]" />
          <label htmlFor={cid} className="text-xs text-ink-2">
            I confirm that permission or the source&apos;s terms allow republishing this image. It becomes public wherever it is linked.
          </label>
        </div>
        <SubmitButton size="sm" pendingLabel="Approving…" icon={<Check size={16} aria-hidden />}>Approve for display</SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </form>
    </details>
  );
}

export function TypeForm({ assetId, current, options }: { assetId: number; current: string | null; options: { value: string; label: string }[] }) {
  const [state, formAction] = useActionState(typeAction, {});
  const sid = `asset-type-${assetId}`;
  return (
    <form action={formAction} className="space-y-1">
      <input type="hidden" name="assetId" value={assetId} />
      <div className="flex items-end gap-2">
        <Field id={sid} label="Type" className="min-w-0 flex-1">
          <select id={sid} name="assetType" defaultValue={current ?? "other"} className={inputCls}>
            {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <SubmitButton size="sm" variant="secondary" pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>Save</SubmitButton>
      </div>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function AssetActions({
  assetId, reviewStatus, canPrimary, isPrimary,
}: { assetId: number; reviewStatus: string; canPrimary: boolean; isPrimary: boolean }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      {canPrimary && !isPrimary && reviewStatus !== "rejected" && (
        <ActionButton action={reviewAction} fields={{ assetId, op: "primary" }} label="Set primary" pendingLabel="Saving…" icon={<Star size={16} aria-hidden />} />
      )}
      {reviewStatus !== "rejected" && (
        <ActionButton action={reviewAction} fields={{ assetId, op: "reject" }} label="Reject" pendingLabel="Rejecting…" icon={<X size={16} aria-hidden />}
          confirm="Reject this image? It will not be displayed, and later runs will not re-add it." />
      )}
      {reviewStatus !== "pending" && (
        <ActionButton action={reviewAction} fields={{ assetId, op: "reset" }} label="Back to pending" pendingLabel="Saving…" variant="ghost"
          icon={<ArrowCounterClockwise size={16} aria-hidden />} />
      )}
      <ActionButton action={reviewAction} fields={{ assetId, op: "delete" }} label="Delete" pendingLabel="Deleting…" variant="danger" icon={<Trash size={16} aria-hidden />}
        confirm="Delete this asset and its stored file? A later run may fetch it again; use Reject to keep it out." />
    </div>
  );
}

export function LogoRunButton({ siteId, label }: { siteId: number; label: string }) {
  return (
    <ActionButton action={logoRunAction} fields={{ siteId }} label="Find logo" pendingLabel="Fetching (about 30 s)…" icon={<MagnifyingGlass size={16} aria-hidden />}
      confirm={`Fetch ${label}'s home page and up to 4 logo images (robots.txt honoured, 5 s between requests)?`} />
  );
}
