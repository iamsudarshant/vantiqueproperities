"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Check, Plus, Scales, X } from "@/components/icons";
import { btn, sectionLabelCls } from "@/components/ui";
import { COMPARE_MAX, compareStore, useCompare } from "@/lib/compare-store";

export function CompareTray() {
  const items = useCompare();
  const path = usePathname();
  // Shown on public pages only; the compare page has its own actions, admin/auth pages don't need it.
  if (items.length === 0 || path.startsWith("/admin") || path.startsWith("/login") || path.startsWith("/compare")) return null;
  const href = `/compare?p=${items.map((i) => encodeURIComponent(i.slug)).join(",")}`;
  const ready = items.length >= 2;
  return (
    <div role="region" aria-label="Compare tray" className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 shadow-lg">
      <div className="mx-auto flex max-w-[1600px] items-center gap-2 overflow-x-auto px-4 py-2">
        <span className={`${sectionLabelCls} hidden shrink-0 sm:inline`}>Compare</span>
        <ul className="flex shrink-0 items-center gap-2">
          {items.map((i) => (
            <li key={i.slug} className="flex shrink-0 items-center gap-0.5 rounded-full border border-line bg-surface-2 py-0.5 pl-3 pr-0.5 text-sm text-ink">
              <span className="max-w-[160px] truncate">{i.name}</span>
              <button
                type="button"
                onClick={() => compareStore.remove(i.slug)}
                aria-label={`Remove ${i.name} from compare`}
                className={btn({ variant: "ghost", size: "sm", className: "h-7 w-7 rounded-full px-0" })}
              >
                <X size={16} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
        {Array.from({ length: COMPARE_MAX - items.length }).map((_, k) => (
          <span key={k} className="hidden h-8 w-24 shrink-0 rounded-full border border-dashed border-line-strong sm:block" aria-hidden />
        ))}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {!ready && <span className="hidden text-xs text-ink-2 md:inline">Add one more project to compare</span>}
          <button type="button" onClick={() => compareStore.clear()} className={btn({ variant: "ghost", size: "sm" })}>
            Clear
          </button>
          <Link
            href={href}
            aria-disabled={!ready}
            tabIndex={ready ? undefined : -1}
            className={btn({ variant: "primary", size: "sm", className: ready ? "" : "pointer-events-none opacity-50" })}
          >
            <Scales size={16} aria-hidden />
            Compare {items.length}/{COMPARE_MAX}
          </Link>
        </div>
      </div>
    </div>
  );
}

/** Toggle a project in the compare tray. The label stays "Compare"; aria-pressed and the icon show the state. */
export function CompareToggle({ slug, name, className = "" }: { slug: string; name: string; className?: string }) {
  const items = useCompare();
  const active = items.some((i) => i.slug === slug);
  return (
    <button
      type="button"
      aria-pressed={active}
      title={active ? "In the compare tray. Select to remove." : "Add to the compare tray"}
      onClick={(e) => {
        e.stopPropagation();
        const r = compareStore.toggle({ slug, name });
        if (!r.ok && r.reason) window.alert(r.reason);
      }}
      className={btn({ variant: active ? "primary" : "secondary", size: "sm", className })}
    >
      {active ? <Check size={16} weight="bold" aria-hidden /> : <Plus size={16} aria-hidden />}
      Compare
    </button>
  );
}
