"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { PencilSimple, X } from "@/components/icons";
import { btn } from "@/components/ui";
import { UnlockForm } from "./UnlockForm";

/**
 * Staff "Edit" button on the public project page. With a fresh MPIN confirmation it links straight to the admin editor
 * (one section, or the whole project); otherwise it first asks for the MPIN in a dialog (lib/edit-unlock).
 */
export function EditButton({
  href, label, srLabel, unlocked, variant = "secondary", size = "sm", section,
}: { href: string; label: string; srLabel?: string; unlocked: boolean; variant?: "primary" | "secondary" | "ghost"; size?: "sm" | "md"; section?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const uid = useId();
  const cls = btn({ variant, size, className: "whitespace-nowrap" });
  const content = (
    <>
      <PencilSimple size={16} aria-hidden />
      {label}
      {srLabel && <span className="sr-only"> {srLabel}</span>}
    </>
  );
  if (unlocked) {
    return <Link href={href} className={cls} data-edit-button={section ?? "project"}>{content}</Link>;
  }
  return (
    <>
      <button type="button" className={cls} data-edit-button={section ?? "project"} aria-haspopup="dialog"
        onClick={() => { setOpen(true); dialog.current?.showModal(); }}>
        {content}
      </button>
      <dialog ref={dialog} aria-labelledby={`${uid}-t`} onClose={() => setOpen(false)} data-unlock-dialog
        className="m-auto w-[min(24rem,calc(100vw-2rem))] rounded-xl border border-line bg-surface p-0 text-ink shadow-xl backdrop:bg-ink/40">
        <div className="space-y-3 p-4">
          <div className="flex items-start justify-between gap-3">
            <h2 id={`${uid}-t`} className="font-display text-lg font-semibold">Confirm your MPIN to edit</h2>
            <button type="button" onClick={() => dialog.current?.close()} className={btn({ variant: "ghost", size: "sm" })} aria-label="Close">
              <X size={18} aria-hidden />
            </button>
          </div>
          <p className="text-sm text-ink-2">For security, staff confirm their MPIN before changing project details. It stays confirmed for 30 minutes.</p>
          {open && <UnlockForm next={href} idPrefix={uid.replace(/:/g, "")} />}
        </div>
      </dialog>
    </>
  );
}
