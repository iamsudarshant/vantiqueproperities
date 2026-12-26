"use client";

import { useActionState, type ReactNode } from "react";
import { Field, FormMessage, hintId, RequiredNote } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Check, LinkIcon, MagnifyingGlass, Plus, ShieldCheck, Trash, X } from "@/components/icons";
import { inputCls, type BtnVariant } from "@/components/ui";
import {
  addSiteAction, checkRobotsAction, crawlNowAction, linkEntityAction, removeSiteAction, reviewFactAction, siteStatusAction,
  unlinkEntityAction, type FormState,
} from "./actions";

type Action = (s: FormState, f: FormData) => Promise<FormState>;

/** One-button form with hidden fields, a pending label, optional confirmation and a live message. */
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
      <FormMessage ok={state.ok} message={state.message} className="max-w-md" />
    </form>
  );
}

export function AddSiteForm() {
  const [state, formAction] = useActionState(addSiteAction, {});
  return (
    <form action={formAction} className="grid gap-4 md:grid-cols-2">
      <Field id="site-url" label="Official website URL" required hint="The developer's own site, e.g. https://www.example.com/. Listing portals are refused.">
        <input id="site-url" name="url" type="url" required inputMode="url" placeholder="https://www.example.com/" aria-describedby={hintId("site-url")} className={inputCls} />
      </Field>
      <Field id="site-label" label="Developer / brand name" required>
        <input id="site-label" name="label" required maxLength={200} className={inputCls} />
      </Field>
      <Field id="site-evidence" label="Evidence that this is the official site" required className="md:col-span-2"
        hint="For example: the URL printed on the promoter's MahaRERA filing, the listed company's annual report, or the stock-exchange filing. At least 10 characters.">
        <textarea id="site-evidence" name="evidence" required minLength={10} maxLength={1000} rows={2} aria-describedby={hintId("site-evidence")} className={inputCls} />
      </Field>
      <Field id="site-dev" label="Promoter entity (optional)" className="md:col-span-2"
        hint="A RERA ID of one of its projects, the exact registered legal name, or a developer id. Needed only for name-based matching; more can be linked later.">
        <input id="site-dev" name="developerRef" placeholder="P51800005229" aria-describedby={hintId("site-dev")} className={inputCls} />
      </Field>
      <div className="flex flex-wrap items-center gap-3 md:col-span-2">
        <SubmitButton pendingLabel="Adding…" icon={<Plus size={16} aria-hidden />}>Add site</SubmitButton>
        <RequiredNote />
        <FormMessage ok={state.ok} message={state.message} />
      </div>
    </form>
  );
}

export function LinkEntityForm({ siteId }: { siteId: number }) {
  const [state, formAction] = useActionState(linkEntityAction, {});
  const fid = `link-dev-${siteId}`;
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="siteId" value={siteId} />
      <Field id={fid} label="Link promoter entity" className="min-w-56 flex-1">
        <input id={fid} name="developerRef" required placeholder="RERA ID or exact legal name" className={inputCls} />
      </Field>
      <SubmitButton size="sm" variant="secondary" pendingLabel="Linking…" icon={<LinkIcon size={16} aria-hidden />}>Link</SubmitButton>
      <FormMessage ok={state.ok} message={state.message} className="w-full" />
    </form>
  );
}

export function UnlinkEntity({ siteId, developerId, name }: { siteId: number; developerId: number; name: string }) {
  return (
    <ActionButton action={unlinkEntityAction} fields={{ siteId, developerId }} label={`Unlink`} pendingLabel="Unlinking…" variant="ghost"
      icon={<X size={16} aria-hidden />} confirm={`Unlink ${name} from this site?`} />
  );
}

export function SiteActions({ siteId, status, isAdmin, label }: { siteId: number; status: string; isAdmin: boolean; label: string }) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <ActionButton action={checkRobotsAction} fields={{ siteId }} label="Check robots.txt" pendingLabel="Checking…" icon={<ShieldCheck size={16} aria-hidden />} />
      {status === "approved" && (
        <ActionButton action={crawlNowAction} fields={{ siteId }} label="Crawl now" pendingLabel="Crawling (up to 75 s)…" variant="primary"
          icon={<MagnifyingGlass size={16} aria-hidden />} />
      )}
      {isAdmin && (
        status === "approved" ? (
          <ActionButton action={siteStatusAction} fields={{ siteId, status: "disabled" }} label="Disable" pendingLabel="Disabling…"
            confirm={`Disable ${label}? It will not be crawled until enabled again.`} />
        ) : (
          <ActionButton action={siteStatusAction} fields={{ siteId, status: "approved" }} label="Enable" pendingLabel="Enabling…" />
        )
      )}
      {isAdmin && (
        <ActionButton action={removeSiteAction} fields={{ siteId }} label="Remove" pendingLabel="Removing…" variant="danger" icon={<Trash size={16} aria-hidden />}
          confirm={`Remove ${label} from the registry? Reviewed facts are kept.`} />
      )}
    </div>
  );
}

export function FactReview({ factId, projectName }: { factId: number; projectName: string }) {
  const [state, formAction] = useActionState(reviewFactAction, {});
  const nid = `fact-note-${factId}`;
  if (state.ok) return <FormMessage ok message={state.message} />;
  return (
    <form action={formAction} className="space-y-2">
      <input type="hidden" name="factId" value={factId} />
      <Field id={nid} label="Reviewer note (optional, saved with a rejection)">
        <input id={nid} name="note" maxLength={500} className={inputCls} />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton size="sm" name="decision" value="approve" pendingLabel="Saving…" icon={<Check size={16} aria-hidden />}
          confirm={`Approve this fact for ${projectName}? It will be stored as indicative with the page as its source.`}>
          Approve
        </SubmitButton>
        <SubmitButton size="sm" variant="secondary" name="decision" value="reject" pendingLabel="Saving…" icon={<X size={16} aria-hidden />}>
          Reject
        </SubmitButton>
      </div>
      <FormMessage ok={state.ok} message={state.message} />
    </form>
  );
}
