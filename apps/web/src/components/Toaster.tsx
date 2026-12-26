"use client";

import { useEffect, useState } from "react";
import { CheckCircle, Info, WarningCircle, X } from "@/components/icons";
import { dismissToast, subscribeToasts, type ToastItem } from "@/lib/toast";

const STYLE: Record<ToastItem["kind"], { cls: string; Icon: typeof Info }> = {
  success: { cls: "border-verified/40 text-verified", Icon: CheckCircle },
  error: { cls: "border-danger/40 text-danger", Icon: WarningCircle },
  info: { cls: "border-info/40 text-info", Icon: Info },
};

/** Renders lib/toast notifications, bottom-centre, above the compare tray and floating buttons. */
export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => subscribeToasts(setItems), []);
  return (
    <div aria-live="polite" aria-relevant="additions" className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-2 px-4 print:hidden">
      {items.map((t) => {
        const { cls, Icon } = STYLE[t.kind];
        return (
          <div key={t.id} role={t.kind === "error" ? "alert" : "status"} className={`vp-toast pointer-events-auto flex w-full max-w-sm items-start gap-2.5 rounded-lg border bg-surface px-3.5 py-3 text-sm shadow-lg ${cls}`}>
            <Icon size={20} weight="fill" aria-hidden className="mt-px shrink-0" />
            <p className="min-w-0 flex-1 text-ink">{t.message}</p>
            <button type="button" onClick={() => dismissToast(t.id)} aria-label="Dismiss notification" className="-m-1 grid h-7 w-7 shrink-0 place-items-center rounded text-ink-3 hover:bg-surface-2 hover:text-ink">
              <X size={14} aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  );
}
