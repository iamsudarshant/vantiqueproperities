"use client";

import Link from "next/link";
import { useActionState, useId, useRef } from "react";
import { Badge } from "@/components/admin/Page";
import { Field, FormMessage, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Check, FloppyDisk, Plus, Trash, X } from "@/components/icons";
import { inputCls } from "@/components/ui";
import {
  createBrandAction, linkPromotersAction, memberAction, removeOverrideAction, setOverrideAction, updateBrandAction, type MapState,
} from "./actions";

const init: MapState = {};
const boxCls = "h-5 w-5 rounded border-line-strong accent-accent";
const cell = "border-b border-line px-3 py-2 align-top";
const head = "sticky top-0 z-10 border-b border-line-strong bg-surface-2 px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-ink-2";

/** "Select all" checkbox for the rows of one form (no state; toggles the named boxes inside the same form). */
function SelectAll({ label }: { label: string }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      className={boxCls}
      onChange={(e) => {
        const form = ref.current?.form;
        form?.querySelectorAll<HTMLInputElement>('input[name="developerId"]').forEach((b) => (b.checked = e.target.checked));
      }}
    />
  );
}

function LogoField({ id }: { id: string }) {
  return (
    <Field id={id} label="Logo (optional)" hint="PNG, JPEG, WebP or SVG, up to 2 MB. Shown publicly only after approval in Admin → Assets.">
      <input id={id} name="logo" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" className={`${inputCls} py-1.5`} />
    </Field>
  );
}

export function CreateBrandForm() {
  const [state, action] = useActionState(createBrandAction, init);
  const id = useId();
  return (
    <form action={action} className="space-y-3" aria-label="Create developer">
      <RequiredNote />
      <div className="grid gap-3 md:grid-cols-3">
        <Field id={`${id}-n`} label="Developer name" required hint="The name buyers know, e.g. “Godrej Properties”.">
          <input id={`${id}-n`} name="name" required minLength={2} maxLength={200} className={inputCls} />
        </Field>
        <Field id={`${id}-w`} label="Website" hint="Official website (optional).">
          <input id={`${id}-w`} name="website" type="url" inputMode="url" placeholder="https://" maxLength={500} className={inputCls} />
        </Field>
        <LogoField id={`${id}-l`} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Creating…" icon={<Plus size={16} aria-hidden />}>Create developer</SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}

export function EditBrandForm({ brand }: { brand: { id: number; name: string; website: string | null } }) {
  const [state, action] = useActionState(updateBrandAction, init);
  const id = useId();
  return (
    <form action={action} className="space-y-3" aria-label="Edit developer">
      <input type="hidden" name="groupId" value={brand.id} />
      <div className="grid gap-3 md:grid-cols-3">
        <Field id={`${id}-n`} label="Developer name" required>
          <input id={`${id}-n`} name="name" required minLength={2} maxLength={200} defaultValue={brand.name} className={inputCls} />
        </Field>
        <Field id={`${id}-w`} label="Website">
          <input id={`${id}-w`} name="website" type="url" inputMode="url" placeholder="https://" maxLength={500} defaultValue={brand.website ?? ""} className={inputCls} />
        </Field>
        <LogoField id={`${id}-l`} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />}>Save developer</SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}

export type LinkRow = {
  developerId: number;
  legalName: string;
  projects: number;
  /** Current developer of the promoter (when it is in one). */
  current: { name: string; status: string; same: boolean } | null;
  reasons?: Array<{ label: string; detail: string }>;
  score?: number;
};

/**
 * Tick promoters and link them to this developer (bulk), as confirmed or suggested, with evidence.
 * `suggestions` adds a "Not this developer" (dismiss) button and appends each promoter's recomputed signals to the evidence.
 */
export function LinkPromotersForm({ groupId, rows, suggestions, caption }: { groupId: number; rows: LinkRow[]; suggestions?: boolean; caption: string }) {
  const [state, action] = useActionState(linkPromotersAction, init);
  const [dState, dismiss] = useActionState(memberAction, init);
  const id = useId();
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="groupId" value={groupId} />
      {suggestions && <input type="hidden" name="fromSuggestions" value="1" />}
      <div className="max-h-[60vh] overflow-auto rounded-lg border border-line bg-surface">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              <th scope="col" className={`${head} w-10`}><SelectAll label={`Select all: ${caption}`} /></th>
              <th scope="col" className={head}>Promoter (legal entity)</th>
              <th scope="col" className={`${head} text-right`}>Projects</th>
              <th scope="col" className={head}>{suggestions ? "Why suggested" : "Current developer"}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.developerId} className="hover:bg-surface-2/70">
                <td className={cell}>
                  <input
                    type="checkbox" name="developerId" value={r.developerId} disabled={r.current?.same} className={boxCls}
                    aria-label={`Select ${r.legalName}`}
                  />
                </td>
                <td className={`${cell} min-w-56`}>
                  <Link href={`/admin/promoters/${r.developerId}`} className="font-medium text-accent underline">{r.legalName}</Link>
                  <span className="ml-1 text-xs tabular-nums text-ink-3">#{r.developerId}</span>
                  {suggestions && r.current && <span className="mt-0.5 block text-xs text-indicative-strong">Now in {r.current.name} ({r.current.status}); linking moves it.</span>}
                </td>
                <td className={`${cell} text-right tabular-nums`}>{r.projects}</td>
                <td className={`${cell} min-w-64 text-xs text-ink-2`}>
                  {suggestions ? (
                    <>
                      {r.score != null && <span className="mr-1 font-semibold tabular-nums text-ink">{Math.round(r.score * 100)}%</span>}
                      {r.reasons?.map((x, i) => (
                        <span key={i} className="block"><span className="font-medium text-ink">{x.label}:</span> {x.detail}</span>
                      ))}
                    </>
                  ) : r.current ? (
                    <span>{r.current.name} <Badge tone={r.current.status === "confirmed" ? "verified" : "indicative"}>{r.current.status}</Badge>{r.current.same ? " (this developer)" : ""}</span>
                  ) : (
                    <span className="text-ink-3">None</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <fieldset className="grid gap-3 rounded-lg border border-line p-3 md:grid-cols-[auto_1fr_140px]">
        <legend className="px-1 text-sm font-medium text-ink">Link the ticked promoters</legend>
        <div role="radiogroup" aria-label="Link status" className="flex flex-col gap-1 text-sm">
          <label className="flex min-h-11 items-center gap-2"><input type="radio" name="status" value="confirmed" defaultChecked={!suggestions} className="h-4 w-4 accent-accent" /> Confirmed (shown publicly)</label>
          <label className="flex min-h-11 items-center gap-2"><input type="radio" name="status" value="suggested" defaultChecked={suggestions} className="h-4 w-4 accent-accent" /> Suggested (review later)</label>
        </div>
        <Field id={`${id}-ev`} label="Evidence (URL or note)" required hint={suggestions ? "Each promoter's own signals are added automatically." : "Why these companies are this developer: brochure, website, RERA filing…"}>
          <input id={`${id}-ev`} name="evidence" required minLength={8} maxLength={600} className={inputCls} />
        </Field>
        <Field id={`${id}-c`} label="Confidence (0–1)" required>
          <input id={`${id}-c`} name="confidence" type="number" min={0} max={1} step={0.05} defaultValue="0.8" required className={inputCls} />
        </Field>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Linking…" icon={<Plus size={16} aria-hidden />} confirm="Link the ticked promoters to this developer?">
          Link selected
        </SubmitButton>
        {suggestions && (
          <button type="submit" formAction={dismiss} name="act" value="dismiss:selected" formNoValidate className="tap inline-flex min-h-11 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-ink-2 hover:bg-surface-2 hover:text-ink">
            <X size={16} aria-hidden /> Not this developer
          </button>
        )}
        <FormMessage ok={state.ok} message={state.message} />
        {suggestions && <FormMessage ok={dState.ok} message={dState.message} />}
      </div>
    </form>
  );
}

export type MemberRowView = { developerId: number; legalName: string; status: string; method: string; evidence: string; confidence: number; projects: number };

/** Linked promoters: confirm / mark suggested / unlink, per row or for the ticked rows. */
export function MembersForm({ groupId, members }: { groupId: number; members: MemberRowView[] }) {
  const [state, action] = useActionState(memberAction, init);
  const id = useId();
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="groupId" value={groupId} />
      <div className="max-h-[70vh] overflow-auto rounded-lg border border-line bg-surface">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <caption className="sr-only">Promoters linked to this developer</caption>
          <thead>
            <tr>
              <th scope="col" className={`${head} w-10`}><SelectAll label="Select all linked promoters" /></th>
              <th scope="col" className={head}>Promoter</th>
              <th scope="col" className={head}>Status</th>
              <th scope="col" className={`${head} text-right`}>Projects</th>
              <th scope="col" className={head}>Evidence</th>
              <th scope="col" className={head}><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <tr key={m.developerId} className="hover:bg-surface-2/70" data-member={m.developerId}>
                <td className={cell}><input type="checkbox" name="developerId" value={m.developerId} className={boxCls} aria-label={`Select ${m.legalName}`} /></td>
                <td className={`${cell} min-w-56`}>
                  <Link href={`/admin/promoters/${m.developerId}`} className="font-medium text-accent underline">{m.legalName}</Link>
                  <span className="ml-1 text-xs tabular-nums text-ink-3">#{m.developerId}</span>
                </td>
                <td className={cell}><Badge tone={m.status === "confirmed" ? "verified" : "indicative"}>{m.status}</Badge></td>
                <td className={`${cell} text-right tabular-nums`}>{m.projects}</td>
                <td className={`${cell} min-w-64 max-w-md text-xs text-ink-2 wrap-anywhere`}>
                  <Badge tone="neutral">{m.method}</Badge> {m.evidence} <span className="tabular-nums text-ink-3">({m.confidence.toFixed(2)})</span>
                </td>
                <td className={`${cell} whitespace-nowrap`}>
                  <span className="flex flex-wrap gap-1">
                    {m.status !== "confirmed" ? (
                      <SubmitButton size="sm" variant="secondary" name="act" value={`confirm:${m.developerId}`} pendingLabel="…" icon={<Check size={16} aria-hidden />}>
                        Confirm<span className="sr-only"> {m.legalName}</span>
                      </SubmitButton>
                    ) : (
                      <SubmitButton size="sm" variant="ghost" name="act" value={`suggest:${m.developerId}`} pendingLabel="…">
                        Unconfirm<span className="sr-only"> {m.legalName}</span>
                      </SubmitButton>
                    )}
                    <SubmitButton
                      size="sm" variant="ghost" name="act" value={`unlink:${m.developerId}`} pendingLabel="…" icon={<Trash size={16} aria-hidden />}
                      confirm={`Unlink ${m.legalName} from this developer? It returns to its previous group.`}
                    >
                      Unlink<span className="sr-only"> {m.legalName}</span>
                    </SubmitButton>
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <Field id={`${id}-note`} label="Note (for unlink)" className="min-w-64 flex-1">
          <input id={`${id}-note`} name="note" maxLength={500} className={inputCls} />
        </Field>
        <SubmitButton name="act" value="confirm:selected" pendingLabel="Confirming…" icon={<Check size={16} aria-hidden />} confirm="Confirm the ticked links? Confirmed links are used on public developer and project pages.">
          Confirm selected
        </SubmitButton>
        <SubmitButton name="act" value="suggest:selected" variant="secondary" pendingLabel="Saving…">Mark selected suggested</SubmitButton>
        <SubmitButton name="act" value="unlink:selected" variant="danger" pendingLabel="Unlinking…" icon={<Trash size={16} aria-hidden />} confirm="Unlink the ticked promoters from this developer?">
          Unlink selected
        </SubmitButton>
      </div>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function OverrideForm({ groupId }: { groupId: number }) {
  const [state, action] = useActionState(setOverrideAction, init);
  const id = useId();
  return (
    <form action={action} className="space-y-3" aria-label="Assign a project to this developer">
      <input type="hidden" name="groupId" value={groupId} />
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <Field id={`${id}-p`} label="Project" required hint="MahaRERA ID (P518…), project slug or #id.">
          <input id={`${id}-p`} name="project" required maxLength={200} className={inputCls} />
        </Field>
        <Field id={`${id}-n`} label="Why (evidence)" required hint="E.g. the developer's brochure or website lists this project.">
          <input id={`${id}-n`} name="note" required minLength={8} maxLength={1000} className={inputCls} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" icon={<Plus size={16} aria-hidden />}>Assign project</SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}

export function RemoveOverrideButton({ groupId, projectId, name }: { groupId: number; projectId: number; name: string }) {
  const [state, action] = useActionState(removeOverrideAction, init);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="projectId" value={projectId} />
      <SubmitButton size="sm" variant="ghost" pendingLabel="Removing…" icon={<Trash size={16} aria-hidden />} confirm={`Remove the override for ${name}? It will follow its promoter's developer again.`}>
        Remove<span className="sr-only"> override for {name}</span>
      </SubmitButton>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}
