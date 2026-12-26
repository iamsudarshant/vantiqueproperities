import Link from "next/link";
import type { ReactNode } from "react";
import { Buildings, CalendarBlank, CurrencyInr, MapPin } from "@/components/icons";
import { ConfidenceTag, EmptyState, LocationBadge, StatusChip } from "@/components/ui";
import { TYPE_LABEL } from "@/lib/filters";
import { formatInr, formatMonthYear } from "@/lib/format";
import type { ProjectCard } from "@/lib/projects";

/**
 * Server-rendered project cards for SEO pages (developer / area).
 * The title is the card's only link; it is stretched over the card so the whole card is clickable
 * without nesting interactive elements.
 */
export function ProjectGrid({ items, empty }: { items: ProjectCard[]; empty?: ReactNode }) {
  if (items.length === 0) {
    return (
      empty ?? (
        <EmptyState icon={Buildings} title="No projects to show">
          No published projects match this view yet.
        </EmptyState>
      )
    );
  }
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((p) => {
        const area = [p.taluka, p.district].filter(Boolean).join(", ");
        const type = p.projectType ? TYPE_LABEL[p.projectType] : null;
        return (
          <li
            key={p.id}
            className="relative flex flex-col rounded-lg border border-line bg-surface p-4 transition-shadow duration-150 focus-within:shadow-sm hover:shadow-sm"
          >
            <div className="flex items-start justify-between gap-2">
              <h3 className="min-w-0 text-base font-semibold leading-snug text-ink">
                <Link
                  href={`/projects/${p.slug}`}
                  className="rounded-sm after:absolute after:inset-0 after:rounded-lg after:content-[''] hover:underline"
                >
                  {p.name}
                </Link>
              </h3>
              <StatusChip status={p.status} />
            </div>
            <p className="mt-1 text-sm text-ink-2">
              {p.developer ?? "Developer unavailable"}
              {type ? ` · ${type}` : ""}
            </p>
            <dl className="mb-3 mt-3 grid gap-1.5 text-sm text-ink-2">
              <div className="flex items-center gap-2">
                <dt className="flex shrink-0 items-center">
                  <MapPin size={16} className="text-ink-3" aria-hidden />
                  <span className="sr-only">Area</span>
                </dt>
                <dd className="min-w-0 truncate">{area || "Area unavailable"}</dd>
              </div>
              <div className="flex items-center gap-2">
                <dt className="flex shrink-0 items-center">
                  <CalendarBlank size={16} className="text-ink-3" aria-hidden />
                  <span className="sr-only">Completion</span>
                </dt>
                <dd className="tabular-nums">Completion {formatMonthYear(p.completion)}</dd>
              </div>
              <div className="flex items-center gap-2">
                <dt className="flex shrink-0 items-center">
                  <CurrencyInr size={16} className="text-ink-3" aria-hidden />
                  <span className="sr-only">Price</span>
                </dt>
                <dd className="flex flex-wrap items-center gap-x-2 tabular-nums">
                  {p.priceMin ? (
                    <>
                      <span className="font-medium text-ink">From {formatInr(p.priceMin)}</span>
                      <ConfidenceTag level={p.priceConfidence} />
                    </>
                  ) : (
                    <span>Price unavailable</span>
                  )}
                </dd>
              </div>
            </dl>
            <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-xs">
              <span className="font-mono text-ink-2">{p.reraIds.split(", ")[0]}</span>
              <LocationBadge status={p.locationStatus} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
