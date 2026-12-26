"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { Field, FormMessage, hintId, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { FloppyDisk, MagnifyingGlass, Plus, Trash } from "@/components/icons";
import { inputCls } from "@/components/ui";
import { COMPANY_STATUSES, DESIGNATIONS } from "@/lib/entities/validate";
import {
  addChargeAction, addDirectorAction, licensedLookupAction, removeChargeAction, removeDirectorAction, saveRegistryAction, type FormState,
} from "./actions";

const TRACEABLE = "Required: every value must be traceable (document name and date, or URL).";

/** After a failed submit, move focus to the first invalid field (design system rule). */
function useFocusFirstInvalid(state: FormState) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok === false) ref.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
  }, [state]);
  return ref;
}

function ErrorText({ id, msg }: { id: string; msg?: string }) {
  if (!msg) return null;
  return <p id={id} className="mt-1 text-xs text-danger">{msg}</p>;
}

/** Text input wired to Field + per-field error. */
function Input({
  name, label, defaultValue, state, hint, required, type = "text", placeholder, list, inputMode, className = "", maxLength,
}: {
  name: string; label: string; defaultValue?: string | number | null; state: FormState; hint?: string; required?: boolean; type?: string;
  placeholder?: string; list?: string; inputMode?: "numeric" | "text" | "url"; className?: string; maxLength?: number;
}) {
  const uid = useId();
  const id = `${uid}-${name}`;
  const err = state.errors?.[name];
  const describedBy = [hint ? hintId(id) : null, err ? `${id}-err` : null].filter(Boolean).join(" ") || undefined;
  return (
    <Field id={id} label={label} hint={hint} required={required} className={className}>
      <input
        id={id} name={name} type={type} defaultValue={defaultValue ?? ""} required={required} placeholder={placeholder} list={list}
        inputMode={inputMode} maxLength={maxLength} className={inputCls} aria-describedby={describedBy} aria-invalid={err ? true : undefined}
      />
      <ErrorText id={`${id}-err`} msg={err} />
    </Field>
  );
}

/** Source note + confidence: required on every save. */
function SourceFields({ state, compact }: { state: FormState; compact?: boolean }) {
  return (
    <div className={`grid gap-3 ${compact ? "sm:grid-cols-[1fr_120px]" : "sm:grid-cols-[1fr_160px]"}`}>
      <Input
        name="sourceNote" label="Source / evidence" required state={state} maxLength={1000}
        placeholder="e.g. MCA master data PDF downloaded 2026-11-17" hint={compact ? undefined : TRACEABLE}
      />
      <Input
        name="confidence" label="Confidence (0–1)" type="number" defaultValue="0.9" state={state} required
        hint={compact ? undefined : "0.9 or more is shown as verified."}
      />
    </div>
  );
}

export type RegistryDefaults = {
  cin_or_llpin: string | null; incorporation_date: string | null; roc: string | null; company_status: string | null;
  authorised_capital: number | null; paid_up_capital: number | null; registered_address: string | null; last_agm_date: string | null; website: string | null;
};

export function RegistryForm({ developerId, values }: { developerId: number; values: RegistryDefaults }) {
  const [s, action] = useActionState(saveRegistryAction, {});
  const ref = useFocusFirstInvalid(s);
  const uid = useId();
  return (
    <form ref={ref} action={action} className="space-y-4" noValidate>
      <input type="hidden" name="developerId" value={developerId} />
      <RequiredNote />
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          name="cin_or_llpin" label="CIN / LLPIN" defaultValue={values.cin_or_llpin} state={s} maxLength={25}
          placeholder="U70100MH2015PTC123456 or AAB-1234" hint="CIN: 21 characters (L/U + 5 digits + state + year + type + 6 digits). LLPIN: AAA-1234."
        />
        <Input name="incorporation_date" label="Incorporation date" type="date" defaultValue={values.incorporation_date} state={s} />
        <Input name="roc" label="ROC" defaultValue={values.roc} state={s} placeholder="RoC-Mumbai" maxLength={80} />
        <Input name="company_status" label="Company status" defaultValue={values.company_status} state={s} list={`${uid}-status`} maxLength={80} placeholder="Active" />
        <datalist id={`${uid}-status`}>
          {COMPANY_STATUSES.map((x) => <option key={x} value={x} />)}
        </datalist>
        <Input name="authorised_capital" label="Authorised capital (₹)" inputMode="numeric" defaultValue={values.authorised_capital} state={s} placeholder="10,00,000" />
        <Input name="paid_up_capital" label="Paid-up capital (₹)" inputMode="numeric" defaultValue={values.paid_up_capital} state={s} placeholder="1,00,000" />
        <Input name="last_agm_date" label="Last AGM date" type="date" defaultValue={values.last_agm_date} state={s} />
        <Input name="website" label="Website" type="url" inputMode="url" defaultValue={values.website} state={s} placeholder="https://" maxLength={500} />
        <Input
          name="registered_address" label="Registered office address" defaultValue={values.registered_address} state={s} className="sm:col-span-2" maxLength={600}
          hint="The company's registered office only. No phone numbers, e-mails or home addresses."
        />
      </div>
      <SourceFields state={s} />
      <div className="flex justify-end">
        <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={20} aria-hidden />}>Save registry details</SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

export function DirectorForm({ developerId }: { developerId: number }) {
  const [s, action] = useActionState(addDirectorAction, {});
  const ref = useFocusFirstInvalid(s);
  const uid = useId();
  return (
    <form ref={ref} action={action} className="space-y-3 rounded-md bg-surface-2 p-3" noValidate>
      <input type="hidden" name="developerId" value={developerId} />
      <p className="text-sm font-medium text-ink">Add or update a director</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input name="din" label="DIN" required inputMode="numeric" maxLength={8} placeholder="01234567" state={s} hint="8 digits" />
        <Input name="name" label="Name" required maxLength={200} state={s} className="lg:col-span-2" />
        <Input name="designation" label="Designation" list={`${uid}-desig`} maxLength={120} state={s} placeholder="Director" />
        <datalist id={`${uid}-desig`}>
          {DESIGNATIONS.map((x) => <option key={x} value={x} />)}
        </datalist>
        <Input name="appointedOn" label="Appointed on" type="date" state={s} />
        <Input name="ceasedOn" label="Ceased on" type="date" state={s} />
      </div>
      <SourceFields state={s} compact />
      <p className="text-xs text-ink-3">Only name, DIN, designation and dates are stored. Never enter phone numbers, e-mails or home addresses.</p>
      <div className="flex justify-end">
        <SubmitButton pendingLabel="Saving…" size="sm" icon={<Plus size={16} aria-hidden />}>Save director</SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

export function ChargeForm({ developerId }: { developerId: number }) {
  const [s, action] = useActionState(addChargeAction, {});
  const ref = useFocusFirstInvalid(s);
  const uid = useId();
  const statusId = `${uid}-status`;
  return (
    <form ref={ref} action={action} className="space-y-3 rounded-md bg-surface-2 p-3" noValidate>
      <input type="hidden" name="developerId" value={developerId} />
      <p className="text-sm font-medium text-ink">Add or update a charge</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input name="lender" label="Lender (charge holder)" required maxLength={300} state={s} className="lg:col-span-2" />
        <Input name="chargeId" label="Charge ID" maxLength={60} state={s} hint="Same ID updates the existing charge." />
        <Input name="amount" label="Amount (₹)" inputMode="numeric" state={s} placeholder="5,00,00,000" />
        <Input name="createdOn" label="Created on" type="date" state={s} />
        <Field id={statusId} label="Status" required>
          <select id={statusId} name="status" defaultValue="open" className={inputCls} aria-invalid={s.errors?.status ? true : undefined}>
            <option value="open">Open</option>
            <option value="satisfied">Satisfied</option>
            <option value="unknown">Unknown</option>
          </select>
        </Field>
      </div>
      <SourceFields state={s} compact />
      <div className="flex justify-end">
        <SubmitButton pendingLabel="Saving…" size="sm" icon={<Plus size={16} aria-hidden />}>Save charge</SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

/** Inline removal with a required reason (written to record_history and audit_log). */
export function RemoveRowForm({ developerId, kind, value, label }: { developerId: number; kind: "director" | "charge"; value: string; label: string }) {
  const [s, action] = useActionState(kind === "director" ? removeDirectorAction : removeChargeAction, {});
  const uid = useId();
  const id = `${uid}-reason`;
  return (
    <form action={action} className="flex min-w-56 flex-col gap-1">
      <input type="hidden" name="developerId" value={developerId} />
      <input type="hidden" name={kind === "director" ? "din" : "chargeRowId"} value={value} />
      <input type="hidden" name="confidence" value="0.9" />
      <div className="flex items-center gap-1">
        <label htmlFor={id} className="sr-only">Reason for removing {label}</label>
        <input id={id} name="sourceNote" required minLength={5} placeholder="Reason / source" className={`${inputCls} h-8 py-1`} />
        <SubmitButton
          variant="danger" size="sm" pendingLabel="Removing…" icon={<Trash size={16} aria-hidden />}
          confirm={`Remove ${label}? The change is kept in the record history.`}
        >
          <span className="sr-only">Remove {label}</span>
        </SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

export function LicensedLookupForm({ developerId }: { developerId: number }) {
  const [s, action] = useActionState(licensedLookupAction, {});
  return (
    <form action={action} className="flex flex-col items-start gap-2">
      <input type="hidden" name="developerId" value={developerId} />
      <SubmitButton variant="secondary" size="sm" pendingLabel="Looking up…" icon={<MagnifyingGlass size={16} aria-hidden />}>
        Look up with licensed provider
      </SubmitButton>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}
