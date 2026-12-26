/**
 * Server-safe layout primitives for admin pages: page header, section cards, badges, tables, pagination.
 * Follow design-system/mmr-property-map/MASTER.md.
 */
import { Collapsible } from "@/components/Collapsible";
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft, ArrowRight } from "../icons";

/* ---------- Page header ---------- */
export function PageHeader({
  title,
  description,
  actions,
  back,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-line pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {back && (
          <Link href={back.href} className="tap mb-2 inline-flex items-center gap-1 rounded-md text-sm font-medium text-accent hover:underline">
            <ArrowLeft size={16} aria-hidden />
            {back.label}
          </Link>
        )}
        <h1 className="wrap-anywhere font-display text-2xl font-semibold tracking-tight text-ink md:text-[32px] md:leading-tight">{title}</h1>
        <span aria-hidden className="mt-2 block h-0.5 w-10 rounded-full bg-accent" />
        {description && <p className="mt-2 max-w-3xl text-sm leading-relaxed text-ink-2">{description}</p>}
        {children}
      </div>
      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ---------- Section card ---------- */
export function SectionCard({
  id,
  title,
  description,
  aside,
  children,
}: {
  id?: string;
  title: string;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Collapsible
      id={id}
      title={title}
      className="scroll-mt-24 rounded-lg border border-line bg-surface shadow-xs"
      headerClassName="flex items-start gap-2 border-b border-line py-2.5 pl-4 pr-3 md:pl-5 [[data-collapsible=closed]>&]:border-b-0"
      bodyClassName="space-y-4 p-4 md:p-5"
      header={
        <div className="flex flex-wrap items-start justify-between gap-3 py-1">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-semibold text-ink">{title}</h2>
            {description && <p className="mt-0.5 text-sm text-ink-2">{description}</p>}
          </div>
          {aside}
        </div>
      }
    >
      {children}
    </Collapsible>
  );
}

/* ---------- Badges (text + colour; never colour alone) ---------- */
export type BadgeTone = "neutral" | "accent" | "verified" | "indicative" | "danger" | "info";
const BADGE: Record<BadgeTone, { cls: string; dot: string }> = {
  neutral: { cls: "bg-surface-3 text-ink-2 ring-ink-3/20", dot: "bg-ink-3" },
  accent: { cls: "bg-accent-soft text-accent-strong ring-accent/25", dot: "bg-accent" },
  verified: { cls: "bg-verified-soft text-verified ring-verified/25", dot: "bg-verified" },
  indicative: { cls: "bg-indicative-soft text-indicative-strong ring-indicative/25", dot: "bg-indicative" },
  danger: { cls: "bg-danger-soft text-danger ring-danger/20", dot: "bg-danger" },
  info: { cls: "bg-info-soft text-info ring-info/20", dot: "bg-pin-completed" },
};

export function Badge({ tone = "neutral", children, title }: { tone?: BadgeTone; children: ReactNode; title?: string }) {
  const b = BADGE[tone];
  return (
    <span title={title} className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${b.cls}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${b.dot}`} />
      {children}
    </span>
  );
}

const IMPORT_STATUS: Record<string, { tone: BadgeTone; label: string }> = {
  dry_run: { tone: "indicative", label: "Dry run" },
  published: { tone: "verified", label: "Published" },
  failed: { tone: "danger", label: "Failed" },
};
export function ImportStatusBadge({ status }: { status: string }) {
  const s = IMPORT_STATUS[status] ?? { tone: "neutral" as const, label: status.replace(/_/g, " ") };
  return <Badge tone={s.tone}>{s.label}</Badge>;
}

const ENQUIRY_STATUS: Record<string, BadgeTone> = {
  new: "accent", contacted: "info", qualified: "info", visit: "indicative", won: "verified", lost: "neutral", spam: "danger",
};
export const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, " ");
export function EnquiryStatusBadge({ status }: { status: string }) {
  return <Badge tone={ENQUIRY_STATUS[status] ?? "neutral"}>{capitalize(status)}</Badge>;
}

/* ---------- Tables: sticky header inside a scroll box (vertical + horizontal) ---------- */
// `relative` makes the scroll box the containing block of absolutely positioned descendants (e.g. sr-only labels), so
// they are clipped with the table instead of widening the page on phones.
export const tableWrapCls = "relative max-h-[70vh] overflow-auto rounded-lg border border-line bg-surface shadow-xs";
export const tableCls = "w-full border-separate border-spacing-0 text-sm tabular-nums";
export const thCls =
  "sticky top-0 z-10 whitespace-nowrap border-b border-line bg-surface-2 px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2";
export const tdCls = "border-b border-line px-3 py-2 align-top";
/** Put on <tbody> so the last row has no bottom border (the wrapper already draws one). */
export const tbodyCls = "[&>tr:last-child>td]:border-b-0 [&>tr:last-child>th]:border-b-0 [&>tr]:transition-colors [&>tr:hover]:bg-surface-2/70";

/* ---------- Pagination ---------- */
export function Pager({ prev, next, prevLabel = "Previous", nextLabel = "Next" }: { prev?: string | null; next?: string | null; prevLabel?: string; nextLabel?: string }) {
  if (!prev && !next) return null;
  const linkCls =
    "tap inline-flex h-10 items-center gap-1.5 rounded-md border border-line-strong/80 bg-surface px-4 text-sm font-semibold text-ink shadow-xs transition-colors duration-150 hover:border-accent/60 hover:bg-surface-2";
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-3">
      {prev ? (
        <Link className={linkCls} href={prev} rel="prev"><ArrowLeft size={16} aria-hidden />{prevLabel}</Link>
      ) : <span />}
      {next ? (
        <Link className={linkCls} href={next} rel="next">{nextLabel}<ArrowRight size={16} aria-hidden /></Link>
      ) : <span />}
    </nav>
  );
}

/* ---------- Segmented links (view switchers / status filters) ---------- */
export function SegmentLinks({ label, items }: { label: string; items: { href: string; label: ReactNode; active: boolean; count?: number }[] }) {
  return (
    <nav aria-label={label} className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="inline-flex gap-1 rounded-lg border border-line bg-surface p-1 shadow-xs">
        {items.map((i) => (
          <li key={i.href}>
            <Link
              href={i.href}
              aria-current={i.active ? "page" : undefined}
              className={`tap inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm font-medium transition-colors duration-150 ${
                i.active ? "bg-navy text-on-accent shadow-xs" : "text-ink-2 hover:bg-surface-2 hover:text-ink"
              }`}
            >
              {i.label}
              {i.count != null && (
                <span className={`tabular-nums text-xs ${i.active ? "text-on-accent/80" : "text-ink-3"}`}>{i.count.toLocaleString("en-IN")}</span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
