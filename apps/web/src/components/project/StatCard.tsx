import type { ComponentType } from "react";
import type { IconProps } from "@/components/icons";

export type StatItem = { label: string; value: number | string | null; hint?: string; icon?: ComponentType<IconProps> };

/** A row of stat cards as a description list. `null` values render as "Unavailable" (never a fake number). */
export function StatGrid({ items, label }: { items: StatItem[]; label?: string }) {
  return (
    <dl aria-label={label} className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
      {items.map(({ label: l, value, hint, icon: Icon }) => {
        const missing = value == null || value === "Unavailable";
        return (
          <div key={l} className="rounded-lg border border-line bg-surface p-4 shadow-xs" data-stat={l}>
            <dt className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">
              {Icon && <Icon size={16} className="shrink-0 text-accent" aria-hidden />}
              <span>{l}</span>
            </dt>
            <dd className={`mt-1.5 tabular-nums ${missing ? "text-base font-medium text-ink-3" : "font-display text-2xl font-semibold lining-nums tracking-tight text-ink"}`}>
              {missing ? "Unavailable" : typeof value === "number" ? value.toLocaleString("en-IN") : value}
            </dd>
            {hint && <dd className="mt-0.5 text-xs text-ink-2">{hint}</dd>}
          </div>
        );
      })}
    </dl>
  );
}
