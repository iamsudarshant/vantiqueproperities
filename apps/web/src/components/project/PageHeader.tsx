import type { ReactNode } from "react";
import { Breadcrumbs, type Crumb } from "./Breadcrumbs";

/** Consistent header for content pages: breadcrumbs, eyebrow, h1, description and actions. */
export function PageHeader({
  crumbs,
  eyebrow,
  title,
  description,
  actions,
}: {
  crumbs?: Crumb[];
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="space-y-3">
      {crumbs && crumbs.length > 0 && <Breadcrumbs items={crumbs} />}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 max-w-3xl">
          {eyebrow && <p className="text-xs font-semibold uppercase tracking-[0.12em] text-accent">{eyebrow}</p>}
          <h1 className="mt-1.5 font-display text-[28px] font-semibold leading-tight tracking-tight text-ink md:text-[36px]">{title}</h1>
          <span aria-hidden className="mt-3 block h-0.5 w-10 rounded-full bg-accent" />
          {description && <div className="mt-3 text-sm leading-relaxed text-ink-2 md:text-[15px]">{description}</div>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
