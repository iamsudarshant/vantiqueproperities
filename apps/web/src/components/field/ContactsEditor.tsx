"use client";

import { useActionState, useEffect, useId, useRef } from "react";
import { FormMessage } from "@/components/admin/Field";
import { SubmitButton } from "@/components/admin/FormControls";
import { Envelope, FloppyDisk, LockSimple, PencilSimple, Phone, Plus, Star, Trash, WhatsappLogo } from "@/components/icons";
import { inputCls } from "@/components/ui";
import { CONTACT_ROLES, contactRoleLabel, whatsappHref } from "@/lib/field/contacts-schema";
import type { SiteContact } from "@/lib/field/contacts";
import { addContactAction, deleteContactAction, updateContactAction } from "@/app/admin/projects/field-actions";

/** Site contacts (Sales Manager, Resource Team…). Staff only: shown in admin, never on public pages. */
export function ContactsEditor({ projectId, contacts }: { projectId: number; contacts: SiteContact[] }) {
  return (
    <div className="space-y-4" data-contacts>
      <p className="flex items-center gap-1.5 text-sm text-ink-2">
        <LockSimple size={16} aria-hidden /> Staff only. These details are never shown on the public site.
      </p>
      {contacts.length > 0 ? (
        <ul className="grid gap-3 md:grid-cols-2">
          {contacts.map((c) => <ContactCard key={c.id} projectId={projectId} c={c} />)}
        </ul>
      ) : (
        <p className="text-sm text-ink-2">No contacts yet. Add the site&apos;s Sales Manager, Resource Team and other people you deal with.</p>
      )}
      <details className="rounded-md border border-line bg-surface-2" open={contacts.length === 0}>
        <summary className="tap flex cursor-pointer items-center gap-1.5 rounded-md px-4 py-3 text-sm font-semibold text-ink">
          <Plus size={16} aria-hidden /> Add a contact
        </summary>
        <div className="border-t border-line p-4">
          <ContactForm projectId={projectId} />
        </div>
      </details>
    </div>
  );
}

function ContactCard({ projectId, c }: { projectId: number; c: SiteContact }) {
  const [ds, delAction] = useActionState(deleteContactAction, {});
  const wa = whatsappHref(c.phone);
  return (
    <li className="space-y-2 rounded-lg border border-line bg-surface p-3 text-sm" data-contact-id={c.id}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold text-ink wrap-anywhere">
            {c.name} {c.isPrimary && <Star size={14} weight="fill" className="inline text-accent" aria-label="Primary contact" />}
          </p>
          <p className="text-xs text-ink-2">{contactRoleLabel(c.role)}{c.designation ? ` · ${c.designation}` : ""}</p>
        </div>
      </div>
      <ul className="space-y-1">
        {c.phone && (
          <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <a href={`tel:${c.phone}`} className="inline-flex items-center gap-1 font-medium text-accent underline"><Phone size={16} aria-hidden />{c.phone}</a>
            {wa && <a href={wa} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-accent underline"><WhatsappLogo size={16} aria-hidden />WhatsApp<span className="sr-only"> {c.name} (opens in a new tab)</span></a>}
          </li>
        )}
        {c.altPhone && <li><a href={`tel:${c.altPhone}`} className="inline-flex items-center gap-1 text-accent underline"><Phone size={16} aria-hidden />{c.altPhone}</a> <span className="text-xs text-ink-3">(alternate)</span></li>}
        {c.email && <li><a href={`mailto:${c.email}`} className="inline-flex items-center gap-1 text-accent underline wrap-anywhere"><Envelope size={16} aria-hidden />{c.email}</a></li>}
      </ul>
      {c.notes && <p className="whitespace-pre-line text-xs text-ink-2 wrap-anywhere">{c.notes}</p>}
      <p className="text-xs text-ink-3">Updated {c.updatedAt}{c.updatedBy ? ` by ${c.updatedBy}` : ""}</p>
      <div className="flex flex-wrap items-start gap-2">
        <details className="min-w-0 flex-1 rounded-md border border-line">
          <summary className="tap flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold text-ink hover:bg-surface-2">
            <PencilSimple size={16} aria-hidden /> Edit<span className="sr-only"> {c.name}</span>
          </summary>
          <div className="border-t border-line p-3"><ContactForm projectId={projectId} c={c} /></div>
        </details>
        <form action={delAction}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="contactId" value={c.id} />
          <SubmitButton variant="danger" size="sm" pendingLabel="Deleting…" icon={<Trash size={16} aria-hidden />} confirm={`Delete the contact “${c.name}”?`}>
            Delete<span className="sr-only"> {c.name}</span>
          </SubmitButton>
        </form>
      </div>
      {ds.message && <FormMessage ok={ds.ok} message={ds.message} />}
    </li>
  );
}

function ContactForm({ projectId, c }: { projectId: number; c?: SiteContact }) {
  const [s, action] = useActionState(c ? updateContactAction : addContactAction, {});
  const uid = useId();
  const id = (k: string) => `${uid}-${k}`;
  const formRef = useRef<HTMLFormElement>(null);
  // A new contact clears the add form after it saves.
  useEffect(() => {
    if (!c && s.ok) formRef.current?.reset();
  }, [s, c]);
  return (
    <form ref={formRef} action={action} className="space-y-3">
      <input type="hidden" name="projectId" value={projectId} />
      {c && <input type="hidden" name="contactId" value={c.id} />}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={id("role")} className="block text-sm font-medium text-ink">Role</label>
          <select id={id("role")} name="role" defaultValue={c?.role ?? "sales_manager"} className={inputCls}>
            {CONTACT_ROLES.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={id("name")} className="block text-sm font-medium text-ink">Name</label>
          <input id={id("name")} name="name" required minLength={2} maxLength={160} defaultValue={c?.name ?? ""} autoComplete="off" className={inputCls} />
        </div>
        <div>
          <label htmlFor={id("phone")} className="block text-sm font-medium text-ink">Phone</label>
          <input id={id("phone")} name="phone" type="tel" inputMode="tel" defaultValue={c?.phone ?? ""} placeholder="98765 43210" autoComplete="off" className={inputCls} />
        </div>
        <div>
          <label htmlFor={id("alt")} className="block text-sm font-medium text-ink">Alternate phone <span className="font-normal text-ink-3">(optional)</span></label>
          <input id={id("alt")} name="altPhone" type="tel" inputMode="tel" defaultValue={c?.altPhone ?? ""} autoComplete="off" className={inputCls} />
        </div>
        <div>
          <label htmlFor={id("email")} className="block text-sm font-medium text-ink">Email <span className="font-normal text-ink-3">(optional)</span></label>
          <input id={id("email")} name="email" type="email" defaultValue={c?.email ?? ""} autoComplete="off" className={inputCls} />
        </div>
        <div>
          <label htmlFor={id("desig")} className="block text-sm font-medium text-ink">Designation <span className="font-normal text-ink-3">(optional)</span></label>
          <input id={id("desig")} name="designation" maxLength={160} defaultValue={c?.designation ?? ""} placeholder="e.g. Senior Sales Manager" className={inputCls} />
        </div>
        <div className="sm:col-span-2">
          <label htmlFor={id("notes")} className="block text-sm font-medium text-ink">Notes <span className="font-normal text-ink-3">(optional)</span></label>
          <textarea id={id("notes")} name="notes" rows={2} maxLength={500} defaultValue={c?.notes ?? ""} placeholder="e.g. Available 11 am–7 pm, Tuesday off" className={inputCls} />
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-ink-2">
          <input type="checkbox" name="isPrimary" defaultChecked={c?.isPrimary ?? false} className="h-4 w-4 rounded border-line-strong accent-accent" /> Main contact for this role
        </label>
        <SubmitButton size="sm" pendingLabel="Saving…" icon={c ? <FloppyDisk size={16} aria-hidden /> : <Plus size={16} aria-hidden />}>
          {c ? "Save contact" : "Add contact"}
        </SubmitButton>
      </div>
      <FormMessage ok={s.ok} message={s.message} />
    </form>
  );
}
