import Link from "next/link";

/** A link chip with an optional count (e.g. talukas, developers). The count is announced with its meaning. */
export function LinkChip({ href, label, count, countLabel }: { href: string; label: string; count?: number; countLabel?: string }) {
  return (
    <Link
      href={href}
      className="tap inline-flex items-center gap-2 rounded-full border border-line-strong/70 bg-surface py-1.5 pl-3.5 pr-1.5 text-sm text-ink shadow-xs transition-colors duration-150 hover:border-accent hover:bg-accent-soft"
    >
      <span>{label}</span>
      {count != null && (
        <span className="rounded-full bg-surface-3 px-2 py-0.5 text-xs font-medium tabular-nums text-ink-2">
          {count.toLocaleString("en-IN")}
          {countLabel && <span className="sr-only"> {countLabel}</span>}
        </span>
      )}
    </Link>
  );
}
