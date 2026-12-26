/**
 * Shared UI primitives (server- and client-safe). Follow design-system/mmr-property-map/MASTER.md.
 */
import { Collapsible } from "./Collapsible";
import { STATUS_LABEL } from "@/lib/filters";
import { CheckCircle, CircleDashed, MapPin, type IconProps } from "./icons";
import type { ComponentType, ReactNode } from "react";

/* ---------- Buttons ---------- */
export type BtnVariant = "primary" | "secondary" | "ghost" | "danger" | "accent";
export type BtnSize = "sm" | "md";

const BTN_BASE =
  "tap inline-flex items-center justify-center gap-1.5 rounded-md font-semibold tracking-[0.005em] transition-colors duration-150 " +
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-50";
const BTN_VARIANT: Record<BtnVariant, string> = {
  primary: "bg-navy text-on-accent shadow-xs hover:bg-navy-2",
  accent: "bg-accent text-on-accent shadow-xs hover:bg-accent-strong",
  secondary: "border border-line-strong/80 bg-surface text-ink shadow-xs hover:border-accent/60 hover:bg-surface-2",
  ghost: "text-ink-2 hover:bg-surface-3/70 hover:text-ink",
  danger: "border border-danger/30 bg-surface text-danger hover:bg-danger-soft",
};
const BTN_SIZE: Record<BtnSize, string> = { sm: "h-8 px-3 text-xs", md: "h-10 px-4 text-sm" };

/** Class names for a button or a link styled as a button. */
export function btn({ variant = "secondary", size = "md", className = "" }: { variant?: BtnVariant; size?: BtnSize; className?: string } = {}) {
  return `${BTN_BASE} ${BTN_VARIANT[variant]} ${BTN_SIZE[size]} ${className}`.trim();
}

/** Shared form control classes (16px on mobile via globals.css). */
export const inputCls =
  "block w-full rounded-md border border-line-strong/70 bg-surface px-3 py-2 text-sm text-ink shadow-xs outline-none transition-colors " +
  "placeholder:text-ink-3 hover:border-line-strong focus:border-accent focus:ring-3 focus:ring-accent/15 aria-[invalid=true]:border-danger";

export const labelCls = "block text-sm font-medium text-ink";
/** Eyebrow / small-caps label (Inter). Section *titles* use SectionHeading (display serif). */
export const sectionLabelCls = "text-xs font-semibold uppercase tracking-[0.08em] text-ink-2";
/** Base card: ivory surface, hairline border, resting elevation. */
export const cardCls = "rounded-lg border border-line bg-surface shadow-xs";
/** Display numbers (profile heroes, stat tiles): serif, lining + tabular figures. */
export const displayNumberCls = "font-display text-2xl font-semibold lining-nums tabular-nums tracking-tight text-ink";

/* ---------- Status / location / confidence ---------- */
const STATUS_STYLE: Record<string, { cls: string; dot: string }> = {
  ongoing: { cls: "bg-pin-ongoing-soft text-pin-ongoing ring-pin-ongoing/25", dot: "bg-pin-ongoing" },
  ongoing_extended: { cls: "bg-indicative-soft text-indicative-strong ring-indicative/25", dot: "bg-pin-extended" },
  completed: { cls: "bg-info-soft text-info ring-info/20", dot: "bg-pin-completed" },
  lapsed: { cls: "bg-danger-soft text-danger ring-danger/20", dot: "bg-pin-other" },
  deregistered: { cls: "bg-danger-soft text-danger ring-danger/20", dot: "bg-pin-other" },
  abeyance: { cls: "bg-surface-3 text-ink-2 ring-ink-3/20", dot: "bg-pin-other" },
  unknown: { cls: "bg-surface-3 text-ink-2 ring-ink-3/20", dot: "bg-pin-other" },
};

/** Registry status: text + matching pin-colour dot (colour is never the only signal). */
export function StatusChip({ status }: { status: string }) {
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.unknown;
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${s.cls}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

const LOC: Record<"verified" | "geocoded" | "pending", { icon: ComponentType<IconProps>; text: string; cls: string; title: string }> = {
  verified: { icon: CheckCircle, text: "Location verified", cls: "text-verified", title: "Location confirmed by an editor with evidence" },
  geocoded: { icon: MapPin, text: "Location indicative", cls: "text-indicative", title: "Location from OpenStreetMap, reviewed by an editor; approximate" },
  pending: { icon: CircleDashed, text: "Location pending", cls: "text-ink-3", title: "The registry does not publish coordinates; no pin is shown until a location is verified" },
};

export function LocationBadge({ status }: { status: "verified" | "geocoded" | "pending" }) {
  const l = LOC[status];
  const Icon = l.icon;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium ${l.cls}`} title={l.title}>
      <Icon size={14} weight={status === "pending" ? "regular" : "fill"} aria-hidden />
      {l.text}
    </span>
  );
}

export function ConfidenceTag({ level }: { level: string }) {
  const map: Record<string, string> = {
    verified: "text-verified", indicative: "text-indicative", estimated: "text-estimated", unavailable: "text-ink-3",
  };
  return <span className={`text-[11px] font-semibold uppercase tracking-wide ${map[level] ?? "text-ink-3"}`}>{level}</span>;
}

/* ---------- Layout helpers ---------- */
export function EmptyState({ icon: Icon, title, children, action }: { icon: ComponentType<IconProps>; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-line-strong bg-surface px-6 py-8 text-center">
      <span aria-hidden className="grid h-11 w-11 place-items-center rounded-full bg-accent-soft text-accent-strong">
        <Icon size={24} />
      </span>
      <p className="text-sm font-semibold text-ink">{title}</p>
      {children && <div className="max-w-md text-sm text-ink-2">{children}</div>}
      {action}
    </div>
  );
}

export function SectionTitle({ id, children, aside }: { id?: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h2 id={id} className={sectionLabelCls}>{children}</h2>
      {aside}
    </div>
  );
}

/* ---------- Editorial section pattern (generic; reused by project modules and admin) ---------- */

/**
 * Serif section heading with an optional eyebrow, description and right-hand slot. A short brass rule
 * sits under the title. `as` sets the heading level (default h2) so outlines stay correct.
 */
export function SectionHeading({
  id, eyebrow, children, description, aside, as: Tag = "h2", size = "md",
}: {
  id?: string;
  eyebrow?: ReactNode;
  children: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  as?: "h1" | "h2" | "h3";
  size?: "sm" | "md" | "lg";
}) {
  const sz = { sm: "text-lg", md: "text-xl md:text-[22px]", lg: "text-2xl md:text-3xl" }[size];
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        {eyebrow && <p className={sectionLabelCls}>{eyebrow}</p>}
        <Tag id={id} className={`font-display font-semibold leading-tight text-ink ${sz} ${eyebrow ? "mt-1" : ""}`}>{children}</Tag>
        <span aria-hidden className="mt-2 block h-0.5 w-8 rounded-full bg-accent" />
        {description && <div className="mt-2 max-w-3xl text-sm leading-relaxed text-ink-2">{description}</div>}
      </div>
      {aside && <div className="flex shrink-0 flex-wrap items-center gap-2">{aside}</div>}
    </div>
  );
}

/** A card-wrapped section: SectionHeading + body. Labelled by its heading for landmarks/skip navigation. */
export function SectionCard({
  id, title, eyebrow, description, aside, children, className = "", headingLevel = "h2", collapseTitle,
}: {
  id?: string;
  title: ReactNode;
  /** Plain-text title for the collapse button when `title` is not a string. */
  collapseTitle?: string;
  eyebrow?: ReactNode;
  description?: ReactNode;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  headingLevel?: "h2" | "h3";
}) {
  const headingId = id ? `${id}-title` : undefined;
  return (
    <Collapsible
      id={id}
      title={collapseTitle ?? (typeof title === "string" ? title : "this section")}
      labelledBy={headingId}
      className={`${cardCls} scroll-mt-24 p-4 md:p-6 ${className}`}
      bodyClassName="mt-4 space-y-4"
      header={
        <SectionHeading id={headingId} eyebrow={eyebrow} description={description} aside={aside} as={headingLevel} size="sm">
          {title}
        </SectionHeading>
      }
    >
      {children}
    </Collapsible>
  );
}

/* ---------- Risk bands (text label always shown; colour is never the only signal) ---------- */
export type RiskBand = "low" | "moderate" | "high" | "very_high" | "critical";
export const RISK_LABEL: Record<RiskBand, string> = {
  low: "Low", moderate: "Moderate", high: "High", very_high: "Very high", critical: "Critical",
};
const RISK_STYLE: Record<RiskBand, { cls: string; dot: string }> = {
  low: { cls: "bg-risk-low-soft text-risk-low ring-risk-low/25", dot: "bg-risk-low" },
  moderate: { cls: "bg-risk-moderate-soft text-risk-moderate ring-risk-moderate/25", dot: "bg-risk-moderate" },
  high: { cls: "bg-risk-high-soft text-risk-high ring-risk-high/25", dot: "bg-risk-high" },
  very_high: { cls: "bg-risk-very-high-soft text-risk-very-high ring-risk-very-high/25", dot: "bg-risk-very-high" },
  critical: { cls: "bg-risk-critical-soft text-risk-critical ring-risk-critical/30", dot: "bg-risk-critical" },
};

/** Risk band pill: dot + label (+ optional suffix such as a score). */
export function RiskBadge({ band, children, title }: { band: RiskBand; children?: ReactNode; title?: string }) {
  const r = RISK_STYLE[band];
  return (
    <span title={title} className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${r.cls}`}>
      <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${r.dot}`} />
      {RISK_LABEL[band]} risk{children ? <span className="font-medium"> · {children}</span> : null}
    </span>
  );
}
