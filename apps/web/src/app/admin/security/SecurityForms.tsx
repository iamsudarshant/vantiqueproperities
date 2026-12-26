"use client";

import { CheckCircle, LockOpen, Prohibit, Wrench } from "@phosphor-icons/react";
import { useActionState, useEffect, useRef, useState } from "react";
import { Field, FormMessage, hintId, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { FloppyDisk } from "@/components/icons";
import { btn, inputCls } from "@/components/ui";
import type { SecurityFormState } from "./actions";

type Action = (prev: SecurityFormState, form: FormData) => Promise<SecurityFormState>;

/** Manual block or allowlist entry. Reason required; a block covering the admin's own IP is refused server-side. */
export function AddRuleForm({ action, durations, yourIp }: { action: Action; durations: readonly { minutes: number; label: string }[]; yourIp: string }) {
  const [s, formAction] = useActionState(action, {});
  const [kind, setKind] = useState<"block" | "allow">("block");
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (s.ok) formRef.current?.reset();
  }, [s]);
  return (
    <form ref={formRef} action={formAction} className="space-y-4" aria-label="Add a block or allowlist entry">
      <RequiredNote />
      <fieldset className="flex flex-wrap gap-4">
        <legend className="sr-only">Entry type</legend>
        {(["block", "allow"] as const).map((k) => (
          <label key={k} className="inline-flex items-center gap-2 text-sm text-ink">
            <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="h-4 w-4 accent-accent" />
            {k === "block" ? "Block (403 for every page and API)" : "Allow (skips every limit and block)"}
          </label>
        ))}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id="sec-ip" label="IP address or CIDR range" required hint={`IPv4 down to /16, IPv6 down to /32. Your current address: ${yourIp}`}>
          <input id="sec-ip" name="ip" required maxLength={64} autoComplete="off" spellCheck={false} placeholder="203.0.113.7 or 203.0.113.0/24" aria-describedby={hintId("sec-ip")} className={inputCls} />
        </Field>
        <Field id="sec-minutes" label="Duration" required>
          <select id="sec-minutes" name="minutes" defaultValue={String(durations[1]?.minutes ?? 60)} className={inputCls}>
            {durations.map((d) => <option key={d.minutes} value={d.minutes}>{d.label}</option>)}
          </select>
        </Field>
      </div>
      <Field id="sec-reason" label="Reason" required hint="Shown in the audit log with your name. Include the evidence, e.g. the event or ticket.">
        <textarea id="sec-reason" name="reason" required minLength={5} maxLength={500} rows={2} aria-describedby={hintId("sec-reason")} className={inputCls} />
      </Field>
      <label className="flex items-start gap-2 text-sm text-ink">
        <input type="checkbox" name="confirm" value="1" required className="mt-0.5 h-4 w-4 accent-accent" />
        {kind === "block"
          ? "I understand everyone on this address or range (including shared office or mobile networks) loses access until it expires or is removed."
          : "I understand this address or range will skip every rate limit and block."}
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton variant={kind === "block" ? "danger" : "primary"} pendingLabel="Saving…" icon={kind === "block" ? <Prohibit size={16} aria-hidden /> : <LockOpen size={16} aria-hidden />}>
          {kind === "block" ? "Block" : "Allow"}
        </SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

/** Unblock / remove an allowlist entry, with a required reason. Collapsed until opened. */
export function RevokeRuleForm({ action, id, label, kind }: { action: Action; id: number; label: string; kind: "block" | "allow" }) {
  const [open, setOpen] = useState(false);
  const [s, formAction] = useActionState(action, {});
  const verb = kind === "allow" ? "Remove" : "Unblock";
  if (!open) {
    return (
      <div>
        <button type="button" onClick={() => setOpen(true)} aria-expanded={false} className={btn({ variant: "secondary", size: "sm" })}>
          <LockOpen size={16} aria-hidden />
          {verb}<span className="sr-only"> {label}</span>
        </button>
        <FormMessage ok={s.ok} message={s.message} />
      </div>
    );
  }
  const fieldId = `revoke-${id}`;
  return (
    <form action={formAction} className="min-w-60 space-y-2 rounded-md border border-line p-3" aria-label={`${verb} ${label}`}>
      <input type="hidden" name="id" value={id} />
      <Field id={fieldId} label="Reason" required>
        <input id={fieldId} name="reason" required minLength={5} maxLength={500} autoComplete="off" className={inputCls} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <SubmitButton variant="primary" size="sm" pendingLabel="Saving…" confirm={`${verb} ${label}?`}>
          {verb}
        </SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className={btn({ variant: "ghost", size: "sm" })}>Cancel</button>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

export type SettingField = { key: string; label: string; help: string; min: number; max: number; value: number; def: number };

/** Thresholds. Turning auto-blocking on asks for confirmation (it starts blocking real addresses). */
export function SecuritySettingsForm({ action, fields, autoBlock }: { action: Action; fields: SettingField[]; autoBlock: boolean }) {
  const [s, formAction] = useActionState(action, {});
  const [auto, setAuto] = useState(autoBlock);
  const confirmText = !autoBlock && auto ? "Turn auto-blocking ON? Visitors who are not signed in and reach the risk threshold will be blocked automatically for the auto-block length, again on every repeat offence." : undefined;
  return (
    <form action={formAction} className="space-y-4" aria-label="Security thresholds">
      <label className="flex items-start gap-3 rounded-md border border-line bg-surface-2 p-3 text-sm text-ink">
        <input type="checkbox" name="auto_block_enabled" value="1" checked={auto} onChange={(e) => setAuto(e.target.checked)} className="mt-0.5 h-4 w-4 accent-accent" />
        <span>
          <span className="font-semibold">Auto-blocking</span>
          <span className="block text-ink-2">
            On = an address that is not signed in and reaches the risk score is blocked for the auto-block length; access returns by
            itself, and a repeat offence blocks it again. Off = log-only (&ldquo;would block&rdquo; events). Signed-in visitors, loopback,
            allowlisted addresses and verified Googlebot/Bingbot are never auto-blocked.
          </span>
        </span>
      </label>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {fields.map((f) => (
          <Field key={f.key} id={`set-${f.key}`} label={f.label} hint={`${f.help} Default ${f.def}; ${f.min}–${f.max}.`}>
            <input
              id={`set-${f.key}`}
              name={f.key}
              type="number"
              inputMode="numeric"
              min={f.min}
              max={f.max}
              step={1}
              required
              defaultValue={f.value}
              aria-describedby={hintId(`set-${f.key}`)}
              className={inputCls}
            />
          </Field>
        ))}
      </div>
      <SubmitButton pendingLabel="Saving…" icon={<FloppyDisk size={16} aria-hidden />} confirm={confirmText}>
        Save thresholds
      </SubmitButton>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}

const OFFENDER_CHOICES = [
  { value: "unblock", label: "Unblock now", help: "Revokes this address's active blocks. A repeat offence blocks it again." },
  { value: "block_permanently", label: "Block permanently", help: "Manual block without expiry (until an admin removes it)." },
  { value: "allow", label: "Mark as allowed", help: "Allowlist: skips every limit and block, and revokes active blocks." },
] as const;

/** Per-offender actions in "Blocked visitors": unblock now, block permanently, allowlist. Reason + confirmation. */
export function OffenderActionForm({ action, ip, blocked }: { action: Action; ip: string; blocked: boolean }) {
  const [open, setOpen] = useState(false);
  const [s, formAction] = useActionState(action, {});
  const [choice, setChoice] = useState<(typeof OFFENDER_CHOICES)[number]["value"]>(blocked ? "unblock" : "block_permanently");
  if (!open) {
    return (
      <div>
        <button type="button" onClick={() => setOpen(true)} aria-expanded={false} className={btn({ variant: "secondary", size: "sm" })}>
          <Wrench size={16} aria-hidden />
          Actions<span className="sr-only"> for {ip}</span>
        </button>
        <FormMessage ok={s.ok} message={s.message} />
      </div>
    );
  }
  const picked = OFFENDER_CHOICES.find((c) => c.value === choice)!;
  const fieldId = `offender-${ip.replace(/[^\w]/g, "-")}`;
  return (
    <form action={formAction} className="min-w-64 space-y-3 rounded-md border border-line p-3" aria-label={`Actions for ${ip}`}>
      <input type="hidden" name="ip" value={ip} />
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium text-ink">Action</legend>
        {OFFENDER_CHOICES.map((c) => (
          <label key={c.value} className="flex items-start gap-2 text-sm text-ink">
            <input type="radio" name="action" value={c.value} checked={choice === c.value} onChange={() => setChoice(c.value)} className="mt-0.5 h-4 w-4 accent-accent" />
            <span>
              {c.label}
              <span className="block text-xs text-ink-3">{c.help}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <Field id={fieldId} label="Reason" required>
        <input id={fieldId} name="reason" required minLength={5} maxLength={500} autoComplete="off" className={inputCls} />
      </Field>
      <label className="flex items-start gap-2 text-sm text-ink">
        <input type="checkbox" name="confirm" value="1" required className="mt-0.5 h-4 w-4 accent-accent" />
        I have checked this visitor&rsquo;s history.
      </label>
      <div className="flex flex-wrap gap-2">
        <SubmitButton
          variant={choice === "block_permanently" ? "danger" : "primary"}
          size="sm"
          pendingLabel="Saving…"
          icon={choice === "unblock" ? <LockOpen size={16} aria-hidden /> : choice === "allow" ? <CheckCircle size={16} aria-hidden /> : <Prohibit size={16} aria-hidden />}
          confirm={`${picked.label}: ${ip}?`}
        >
          {picked.label}
        </SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className={btn({ variant: "ghost", size: "sm" })}>Cancel</button>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}
