import Link from "next/link";
import { CaretRight } from "@/components/icons";

export type Crumb = { label: string; href?: string };

/** Breadcrumb trail: `<nav aria-label="Breadcrumb">` + `<ol>`; the last item is the current page. */
export function Breadcrumbs({ items }: { items: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="text-xs text-ink-2">
      <ol className="flex flex-wrap items-center gap-x-1 gap-y-0.5">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={`${i}-${c.label}`} className="flex min-w-0 items-center gap-1">
              {c.href && !last ? (
                <Link href={c.href} className="rounded-sm py-1 underline decoration-line-strong underline-offset-2 transition-colors hover:text-ink hover:decoration-current">
                  {c.label}
                </Link>
              ) : (
                <span aria-current={last ? "page" : undefined} className="truncate py-1 font-medium text-ink">{c.label}</span>
              )}
              {!last && <CaretRight size={12} className="shrink-0 text-ink-3" aria-hidden />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
