import Link from "next/link";
import type { ComponentType } from "react";
import type { IconProps } from "../icons";

type Tone = "default" | "accent" | "verified" | "indicative" | "danger";

const TONE_ICON: Record<Tone, string> = {
  default: "text-ink-3",
  accent: "text-accent",
  verified: "text-verified",
  indicative: "text-indicative",
  danger: "text-danger",
};

/**
 * A single headline number. `data-stat` + the `p.text-2xl` value are E2E contracts — keep both.
 * Also used on public pages (areas, developers), so every prop beyond label/value/hint stays optional.
 * With `href` the whole card is a link (e.g. a dashboard card opening the matching filtered list).
 */
export function Stat({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
  href,
}: {
  label: string;
  value: number | string;
  hint?: string;
  icon?: ComponentType<IconProps>;
  tone?: Tone;
  href?: string;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2">{label}</p>
        {Icon && <Icon size={20} aria-hidden className={`shrink-0 ${TONE_ICON[tone]}`} />}
      </div>
      <p className="mt-1.5 font-display text-2xl font-semibold lining-nums tabular-nums tracking-tight text-ink">
        {typeof value === "number" ? value.toLocaleString("en-IN") : value}
      </p>
      {hint && <p className="mt-1 text-xs text-ink-3">{hint}</p>}
    </>
  );
  if (href) {
    return (
      <Link
        href={href}
        data-stat={label}
        className="tap block rounded-lg border border-line bg-surface p-4 shadow-xs transition-colors duration-150 hover:border-accent/60 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {body}
      </Link>
    );
  }
  return (
    <div className="rounded-lg border border-line bg-surface p-4 shadow-xs" data-stat={label}>
      {body}
    </div>
  );
}

/** Responsive grid for Stat cards. */
export function StatGrid({ children, cols = 4 }: { children: React.ReactNode; cols?: 3 | 4 | 5 | 6 | 8 }) {
  const lg = { 3: "lg:grid-cols-3", 4: "lg:grid-cols-4", 5: "lg:grid-cols-5", 6: "md:grid-cols-3 xl:grid-cols-6", 8: "md:grid-cols-4 xl:grid-cols-8" }[cols];
  return <div className={`grid grid-cols-2 gap-3 ${lg}`}>{children}</div>;
}

/** Two-column label/value table. The caption is the table's accessible name ("Publish result" is an E2E contract). */
export function KeyValueTable({ rows, caption }: { rows: [string, number | string][]; caption: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-line bg-surface shadow-xs">
      <table className="w-full text-sm">
        <caption className="border-b border-line px-4 py-3 text-left font-display text-base font-semibold text-ink">{caption}</caption>
        <tbody className="divide-y divide-line">
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th scope="row" className="px-4 py-2 text-left font-normal text-ink-2">{k}</th>
              <td className="px-4 py-2 text-right tabular-nums text-ink">{typeof v === "number" ? v.toLocaleString("en-IN") : v}</td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td className="px-4 py-3 text-ink-3" colSpan={2}>None</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
