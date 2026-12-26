"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";
import { X } from "@/components/icons";
import { btn } from "@/components/ui";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), summary';

/**
 * Mobile bottom sheet (modal dialog). Mount it only while open: on mount focus moves into the sheet,
 * Escape closes it, Tab stays inside, and on unmount focus returns to the element that opened it.
 */
export function Sheet({ title, onClose, children, footer, className = "" }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab" || !panel.current) return;
      const els = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      if (els.length === 0) return;
      const first = els[0];
      const last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (trigger?.isConnected) trigger.focus();
    };
  }, []);

  return (
    <div className={`fixed inset-0 z-50 ${className}`}>
      <div aria-hidden className="absolute inset-0 bg-ink/40" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="absolute inset-x-0 bottom-0 flex max-h-[85dvh] flex-col overflow-hidden rounded-t-xl bg-surface-2 shadow-lg"
      >
        <div className="relative flex shrink-0 items-center justify-between gap-3 border-b border-line bg-surface py-2 pl-4 pr-2">
          <span aria-hidden className="absolute left-1/2 top-1.5 h-1 w-10 -translate-x-1/2 rounded-full bg-line-strong" />
          <h2 id={titleId} className="pt-1 font-display text-lg font-semibold text-ink">{title}</h2>
          <button ref={closeBtn} type="button" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`} className={btn({ variant: "ghost", size: "md", className: "w-10 px-0" })}>
            <X size={20} aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
        {footer && <div className="shrink-0 border-t border-line bg-surface px-4 py-3">{footer}</div>}
      </div>
    </div>
  );
}
