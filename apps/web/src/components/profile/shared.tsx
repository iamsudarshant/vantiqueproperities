/**
 * Shared building blocks for the enriched-profile sections (server components).
 * Follows design-system/mmr-property-map/MASTER.md: cards, section labels, underlined in-text links,
 * tables with <caption> and scope, provenance on every section.
 */
import type { ReactNode } from "react";
import { Collapsible } from "@/components/Collapsible";
import { cardCls } from "@/components/ui";
import type { Provenance } from "@/lib/profile";
import { pct } from "@/lib/quality/labels";
import { scrub } from "@/lib/dd/source-record";

export const linkInText = "font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:text-accent-strong hover:decoration-accent";
export const thCls = "py-2 pr-3 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-ink-2";
export const tdCls = "py-2 pr-3 align-top";

/** Heading level for profile cards: h2 standalone (developer page), h3 when nested in a dossier module. */
export type HeadingLevel = "h2" | "h3";

export function ProfileSection({ id, title, aside, children, provenance, level: H = "h2" }: { id: string; title: string; aside?: ReactNode; children: ReactNode; provenance?: ReactNode; level?: HeadingLevel }) {
  return (
    <Collapsible
      id={`${id}-section`}
      title={title}
      labelledBy={id}
      className={`${cardCls} p-4 md:p-5`}
      headerClassName="flex items-center gap-2"
      header={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <H id={id} className="font-display text-lg font-semibold leading-tight text-ink">{title}</H>
          {aside}
        </div>
      }
    >
      {children}
      {provenance}
    </Collapsible>
  );
}

/** "Source: MahaRERA project page · fetched 2026-11-17 · confidence 100%". */
export function ProvenanceLine({ p, fallback, note }: { p: Provenance | null | undefined; fallback?: string; note?: ReactNode }) {
  return (
    <p className="mt-3 text-xs text-ink-3">
      Source:{" "}
      {p ? (
        <>
          {p.sourceUrl ? (
            <a href={p.sourceUrl} target="_blank" rel="noopener nofollow" className="underline underline-offset-2 hover:text-ink">{scrub(p.sourceName)}</a>
          ) : (
            scrub(p.sourceName)
          )}
          {p.fetchedAt ? ` · fetched ${p.fetchedAt.slice(0, 10)}` : " · fetch date not recorded"}
          {` · confidence ${p.confidence != null ? pct(p.confidence) : p.confidenceLabel ?? "not recorded"}`}
          {p.method ? ` · ${p.method.replace("_", " ")}` : ""}
        </>
      ) : (
        fallback ?? "not recorded"
      )}
      {note ? <> {note}</> : null}
    </p>
  );
}

/**
 * Horizontal scroll container for wide tables. Focusable and labelled so keyboard users can scroll it
 * (axe: scrollable-region-focusable). role="group" is not a landmark.
 */
export function ScrollArea({ label, className = "mt-2", children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} tabIndex={0} className={`${className} relative overflow-x-auto rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent`}>
      {children}
    </div>
  );
}

export function Unavailable({ children = "Not captured" }: { children?: ReactNode }) {
  return <span className="font-normal text-ink-3">{children}</span>;
}

export function fmtInt(n: number | null | undefined): ReactNode {
  return n == null ? <Unavailable>—<span className="sr-only">not recorded</span></Unavailable> : n.toLocaleString("en-IN");
}

/** Groups rows by RERA ID, preserving order. */
export function byRera<T extends { reraId: string | null }>(rows: T[]): Array<[string, T[]]> {
  const m = new Map<string, T[]>();
  for (const r of rows) {
    const k = r.reraId ?? "";
    m.set(k, [...(m.get(k) ?? []), r]);
  }
  return [...m.entries()];
}

/** A sub-heading per RERA ID when a project has several registrations. */
export function ReraHeading({ reraId, show }: { reraId: string; show: boolean }) {
  if (!show || !reraId) return null;
  return <h3 className="mt-4 text-sm font-semibold text-ink">MahaRERA <span className="font-mono">{reraId}</span></h3>;
}
