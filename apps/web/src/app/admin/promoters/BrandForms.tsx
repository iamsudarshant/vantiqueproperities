"use client";

import { useActionState, useId } from "react";
import { Field, FormMessage, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Check, Plus, Trash, X } from "@/components/icons";
import { inputCls } from "@/components/ui";
import { confirmSuggestionAction, dismissSuggestionAction, linkBrandAction, unlinkBrandAction, type BrandFormState } from "./brand-actions";

const init: BrandFormState = {};

/** Create-or-choose a brand and attach a promoter to it (evidence + confidence required). */
export function LinkBrandForm({ brands, defaultDeveloperId }: { brands: { groupId: number; name: string }[]; defaultDeveloperId?: number }) {
  const [state, action] = useActionState(linkBrandAction, init);
  const id = useId();
  return (
    <form action={action} className="space-y-3">
      <RequiredNote />
      <div className="grid gap-3 md:grid-cols-3">
        <Field id={`${id}-dev`} label="Promoter id" required hint="From the promoter list, e.g. 421.">
          <input id={`${id}-dev`} name="developerId" required inputMode="numeric" defaultValue={defaultDeveloperId ?? ""} className={inputCls} />
        </Field>
        <Field id={`${id}-grp`} label="Existing brand" hint="Or leave empty and type a new brand name.">
          <select id={`${id}-grp`} name="groupId" className={inputCls} defaultValue="">
            <option value="">New brand…</option>
            {brands.map((b) => (
              <option key={b.groupId} value={b.groupId}>{b.name}</option>
            ))}
          </select>
        </Field>
        <Field id={`${id}-name`} label="New brand name" hint="Used only when no existing brand is chosen.">
          <input id={`${id}-name`} name="brandName" maxLength={200} placeholder="e.g. Marathon" className={inputCls} />
        </Field>
      </div>
      <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
        <Field id={`${id}-ev`} label="Evidence (URL or note)" required hint="Why these companies are one brand: a brochure, the brand's website, a RERA filing…">
          <input id={`${id}-ev`} name="evidence" required minLength={8} maxLength={1000} className={inputCls} />
        </Field>
        <Field id={`${id}-conf`} label="Confidence (0–1)" required>
          <input id={`${id}-conf`} name="confidence" type="number" min={0} max={1} step={0.05} defaultValue="0.8" required className={inputCls} />
        </Field>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Linking…" icon={<Plus size={16} aria-hidden />}>Link promoter to brand</SubmitButton>
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}

export function UnlinkButton({ developerId, label }: { developerId: number; label: string }) {
  const [state, action] = useActionState(unlinkBrandAction, init);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="developerId" value={developerId} />
      <SubmitButton
        variant="ghost" size="sm" pendingLabel="Unlinking…" icon={<Trash size={16} aria-hidden />}
        confirm={`Unlink ${label} from this brand? It returns to its previous group.`}
      >
        Unlink<span className="sr-only"> {label}</span>
      </SubmitButton>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function ConfirmSuggestion({ suggestionId, developerId, label }: { suggestionId: string; developerId?: number; label: string }) {
  const [state, action] = useActionState(confirmSuggestionAction, init);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="suggestionId" value={suggestionId} />
      {developerId && <input type="hidden" name="developerId" value={developerId} />}
      <SubmitButton size="sm" variant={developerId ? "secondary" : "primary"} pendingLabel="Linking…" icon={<Check size={16} aria-hidden />}>
        {label}
      </SubmitButton>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}

export function DismissSuggestion({ suggestionId, developerId, name }: { suggestionId: string; developerId: number; name: string }) {
  const [state, action] = useActionState(dismissSuggestionAction, init);
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="suggestionId" value={suggestionId} />
      <input type="hidden" name="developerId" value={developerId} />
      <SubmitButton size="sm" variant="ghost" pendingLabel="Dismissing…" icon={<X size={16} aria-hidden />}>
        Not this brand<span className="sr-only">: {name}</span>
      </SubmitButton>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}
