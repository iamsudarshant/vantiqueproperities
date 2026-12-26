"use client";

import Link from "next/link";
import { memo, useCallback } from "react";
import { MapPin } from "@/components/icons";
import { btn, LocationBadge, StatusChip } from "@/components/ui";
import { approximateLabel } from "@/lib/address";
import { TYPE_LABEL } from "@/lib/filters";
import { formatInr, formatMonthYear } from "@/lib/format";
import type { ProjectCard } from "@/lib/projects";
import { CompareToggle } from "./CompareTray";

/**
 * One result in the explore list. Memoised (perf, spec §10): hovering a card or a pin changes only the hovered id in
 * Explorer, so the other cards keep their props (stable callbacks from Explorer) and do not re-render.
 */
export const ResultCard = memo(function ResultCard({ p, selected, onHover, onFocusMap }: {
  p: ProjectCard;
  selected?: boolean;
  onHover?: (id: number | null) => void;
  onFocusMap?: (p: ProjectCard) => void;
}) {
  const enter = useCallback(() => onHover?.(p.id), [onHover, p.id]);
  const leave = useCallback(() => onHover?.(null), [onHover]);
  const place = p.address ?? [p.taluka, p.district].filter(Boolean).join(", ");
  const approx = approximateLabel(p.accuracyM);
  return (
    <article
      data-project-card={p.slug}
      onMouseEnter={enter}
      onMouseLeave={leave}
      className={`rounded-lg border bg-surface p-4 shadow-xs transition-[box-shadow,border-color] duration-150 hover:border-line-strong hover:shadow-sm ${selected ? "border-accent ring-2 ring-accent/20" : "border-line"}`}
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 font-display text-[17px] font-semibold leading-snug text-ink">
          <Link href={`/projects/${p.slug}`} className="rounded-sm decoration-accent underline-offset-[3px] hover:underline">{p.name}</Link>
        </h3>
        <StatusChip status={p.status} />
      </div>
      <p className="mt-1 truncate text-sm text-ink-2">{p.developer ?? "Developer unavailable"}</p>
      <p className="truncate text-sm text-ink-2" title={place || undefined} data-card-address>{place || "Location unavailable"}</p>

      <dl className="mt-3 grid grid-cols-3 gap-3 rounded-md border border-line/70 bg-surface-2 px-3 py-2 text-xs">
        <div className="min-w-0">
          <dt className="text-ink-2">Completion</dt>
          <dd className="mt-0.5 font-semibold tabular-nums text-ink">{formatMonthYear(p.completion)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-2">Units</dt>
          <dd className="mt-0.5 font-semibold tabular-nums text-ink">{p.totalUnits != null ? p.totalUnits.toLocaleString("en-IN") : "Unavailable"}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-ink-2">Price from</dt>
          <dd className="mt-0.5 font-semibold tabular-nums text-ink">{p.priceMin ? formatInr(p.priceMin) : "Unavailable"}</dd>
        </div>
      </dl>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1">
        <LocationBadge status={p.locationStatus} />
        {approx && p.locationStatus !== "pending" && <span className="text-xs font-medium text-indicative-strong">{approx}</span>}
        {p.projectType && <span className="text-xs text-ink-2">{TYPE_LABEL[p.projectType]}</span>}
        <span className="min-w-0 truncate font-mono text-xs tabular-nums text-ink-3" title="MahaRERA registration">{p.reraIds}</span>
      </div>

      <div className="mt-3 flex items-center justify-end gap-2 border-t border-line pt-3">
        {p.locationStatus !== "pending" && onFocusMap && (
          <button type="button" onClick={() => onFocusMap(p)} className={btn({ variant: "ghost", size: "sm" })}>
            <MapPin size={16} aria-hidden />
            Show on map
          </button>
        )}
        <CompareToggle slug={p.slug} name={p.name} />
      </div>
    </article>
  );
});
