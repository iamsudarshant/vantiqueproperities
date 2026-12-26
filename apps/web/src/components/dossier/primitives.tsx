/**
 * Building blocks for the due-diligence dossier on /projects/[slug] (server-safe). Evidence from the project files is
 * always cited as the manual assessment of the MahaRERA official website, never by file name or tile.
 * Follows design-system/mmr-property-map/MASTER.md: editorial SectionHeading per module, ivory cards, text labels on
 * every status, "Not available in source files" instead of blanks, a citation and verification status on every value.
 */
import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "@/components/admin/Page";
import { Collapsible } from "@/components/Collapsible";
import { CircleDashed } from "@/components/icons";
import { cardCls, RiskBadge, SectionHeading, type RiskBand } from "@/components/ui";
import type { ProjectDossier } from "@/lib/dd/queries";
import { MAHARERA_ASSESSMENT_LABEL, MAHARERA_ASSESSMENT_SHORT } from "@/lib/dd/source-label";
import { scrub } from "@/lib/dd/source-record";

export { MAHARERA_ASSESSMENT_LABEL, MAHARERA_ASSESSMENT_SHORT };

export { scrub };

export const NOT_AVAILABLE = "Not available in source files";
export const linkCls = "font-medium text-accent underline decoration-accent/40 underline-offset-2 hover:text-accent-strong hover:decoration-accent";

export type Modules = ProjectDossier["modules"];
export type Provenance = Extract<Modules["sourcesAudit"], { status: "ok" }>["data"]["provenance"];
export type Conflicts = Extract<Modules["sourcesAudit"], { status: "ok" }>["data"]["conflicts"];
export type ModuleSource = "verified" | "unverified" | "mixed" | "external";

/* ------------------------------------------------------------------ formatting */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "18 Nov 2026". Date-only values are shown as written; UTC timestamps ("YYYY-MM-DD HH:MM:SS" / ISO) are shown in IST. */
export function fmtDate(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = String(v);
  let y: number, m: number, d: number;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) [y, m, d] = s.split("-").map(Number);
  else {
    const t = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
    if (Number.isNaN(t)) return s;
    const ist = new Date(t + 5.5 * 3600_000);
    [y, m, d] = [ist.getUTCFullYear(), ist.getUTCMonth() + 1, ist.getUTCDate()];
  }
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

const nf2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const fmt2 = (n: number) => nf2.format(n);
export const fmtInt = (n: number | null | undefined) => (n == null ? null : n.toLocaleString("en-IN"));
export const pct = (x: number | null | undefined) => (x == null ? "—" : `${Math.round(Number(x) * 100)}%`);

/** sq m (as filed) and sq ft (converted), both at 2 dp. */
export function Area({ v }: { v: { sqm: number; sqft: number | null } | null | undefined }) {
  if (!v) return <Missing />;
  return (
    <span className="tabular-nums" title={`As filed: ${v.sqm} sq m`}>
      {fmt2(v.sqm)} sq m <span className="font-normal text-ink-2">· {v.sqft == null ? "—" : fmt2(v.sqft)} sq ft</span>
    </span>
  );
}

export function Missing({ children = "Not in source file" }: { children?: ReactNode }) {
  return <span className="font-normal text-ink-3">{children}</span>;
}

/** Value or a "not in source file" marker (never a blank). */
export function val(v: ReactNode): ReactNode {
  return v == null || v === "" ? <Missing /> : v;
}

/* ------------------------------------------------------------------ risk bands */

export const BAND_KEY: Record<string, RiskBand> = { Low: "low", Moderate: "moderate", High: "high", "Very High": "very_high", Critical: "critical" };
export function Band({ band, children }: { band: string; children?: ReactNode }) {
  const k = BAND_KEY[band];
  return k ? <RiskBadge band={k}>{children}</RiskBadge> : <Badge>{band}</Badge>;
}

/* ------------------------------------------------------------------ verification + citations */

export type Verification = "verified" | "unverified" | "review" | "mixed" | "external";
const VERIFY: Record<Verification, { tone: BadgeTone; label: string }> = {
  verified: { tone: "verified", label: "Verified" },
  unverified: { tone: "indicative", label: "From source file, not yet verified" },
  review: { tone: "danger", label: "Needs review" },
  mixed: { tone: "info", label: "Partly verified" },
  external: { tone: "info", label: "External source" },
};
export function VerifyBadge({ status }: { status: Verification }) {
  const v = VERIFY[status];
  return <Badge tone={v.tone}>{v.label}</Badge>;
}
export const fromModuleSource = (s: ModuleSource): Verification => (s === "verified" ? "verified" : s === "mixed" ? "mixed" : s === "external" ? "external" : "unverified");

export type Cite = { label: string; date: string | null; fileId: number | null; url: string | null; status: Verification };

/**
 * Citation for a module from field provenance: source (the MahaRERA assessment for project-file values), and the verification state
 * (all fields ≥ 0.95 confidence → verified; an open conflict on any field → needs review; else not yet verified).
 */
export function citeFrom(prov: Provenance, conflicts: Conflicts, entities: string[], fields?: string[]): Cite[] {
  const rows = prov.filter((p) => entities.includes(p.entity) && (!fields || fields.includes(p.field)));
  if (!rows.length) return [];
  const open = new Set(conflicts.filter((c) => c.resolution == null).map((c) => `${c.entity}|${c.field}`));
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${r.sourceName ?? r.sourceType}|${r.file?.fileId ?? ""}|${/^https?:/.test(r.sourceRef ?? "") ? r.sourceRef : ""}`;
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  return [...groups.values()].map((g) => {
    const conf = g.map((r) => Number(r.confidence ?? 0));
    const review = g.some((r) => open.has(`${r.entity}|${r.field}`));
    const verified = conf.every((c) => c >= 0.95);
    const anyVerified = conf.some((c) => c >= 0.95);
    const latest = g.map((r) => r.retrievedAt).filter(Boolean).sort().at(-1) ?? null;
    const fromFile = g[0].sourceType === "project_file" || g[0].file != null;
    return {
      label: fromFile ? MAHARERA_ASSESSMENT_LABEL : scrub(g[0].sourceName ?? g[0].sourceType) ?? "Source",
      date: fromFile ? null : fmtDate(latest),
      fileId: g[0].file?.fileId ?? null,
      url: /^https?:/.test(g[0].sourceRef ?? "") ? g[0].sourceRef : null,
      status: review ? "review" : verified ? "verified" : anyVerified ? "mixed" : g[0].sourceType === "project_file" ? "unverified" : "external",
    } satisfies Cite;
  });
}

/** One compact citation line: "Source: Manual assessment of the MahaRERA official website on 18/11/2026 · [badge]". */
export function CitationLine({ cites, fallback, team, fallbackStatus }: { cites: Cite[]; fallback?: ReactNode; team: boolean; fallbackStatus?: Verification }) {
  if (!cites.length) {
    return (
      <p className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line pt-3 text-xs text-ink-3">
        <span>Source: {fallback ?? MAHARERA_ASSESSMENT_LABEL}</span>
        {fallbackStatus && <VerifyBadge status={fallbackStatus} />}
      </p>
    );
  }
  return (
    <ul className="mt-3 space-y-1 border-t border-line pt-3 text-xs text-ink-3">
      {cites.map((c, i) => (
        <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>
            Source:{" "}
            {c.url ? <a href={c.url} target="_blank" rel="noopener nofollow" className={linkCls}>{c.label}</a> : c.label}
            {c.date ? `, recorded ${c.date}` : ""}
            {team && c.fileId != null && (
              <>
                {" · "}
                <a href={`/admin/source-files/${c.fileId}`} className={linkCls}>assessment record #{c.fileId}</a>
              </>
            )}
          </span>
          <VerifyBadge status={c.status} />
        </li>
      ))}
    </ul>
  );
}

/** Per-row evidence citation (complaints, encumbrances): the MahaRERA assessment; team members get a link to the record. */
export function FileRef({ file, team }: { file: { fileId: number } | null | undefined; team: boolean }) {
  if (!file) return <Missing>—</Missing>;
  return team ? <a href={`/admin/source-files/${file.fileId}`} className={linkCls}>{MAHARERA_ASSESSMENT_SHORT}</a> : <span>{MAHARERA_ASSESSMENT_SHORT}</span>;
}

/** The data disclaimer, shown prominently (risk / buyer / verdict modules). */
export function Disclaimer({ text }: { text: string }) {
  return (
    <p className="rounded-md border border-line-strong/70 bg-surface-2 px-3 py-2 text-xs leading-relaxed text-ink-2" data-disclaimer>
      <span className="font-semibold text-ink">Disclaimer: </span>{text}
    </p>
  );
}

/* ------------------------------------------------------------------ layout */

export function DossierModule({
  n, id, title, description, aside, children,
}: { n: number; id: string; title: string; description?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <Collapsible
      id={id}
      title={title}
      labelledBy={`${id}-title`}
      className="scroll-mt-32 lg:scroll-mt-24"
      bodyClassName="mt-4 space-y-4"
      header={
        <SectionHeading id={`${id}-title`} eyebrow={`Module ${String(n).padStart(2, "0")}`} description={description} aside={aside}>
          {title}
        </SectionHeading>
      }
    >
      <div data-module={n} className="space-y-4">{children}</div>
    </Collapsible>
  );
}

export function DataCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`${cardCls} p-4 md:p-5 ${className}`}>{children}</div>;
}

/** The honest empty state: "Not available in source files" + the reason. Never implies low risk. */
export function MissingState({ reason, hint }: { reason?: string | null; hint?: ReactNode }) {
  const r = reason && reason !== NOT_AVAILABLE ? reason : null;
  return (
    <div className="flex gap-3 rounded-lg border border-dashed border-line-strong bg-surface p-4" data-state="missing">
      <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-strong">
        <CircleDashed size={20} />
      </span>
      <div className="min-w-0 text-sm">
        <p className="font-semibold text-ink">{NOT_AVAILABLE}</p>
        {r && <p className="mt-0.5 text-ink-2">{r}</p>}
        {hint && <p className="mt-0.5 text-ink-2">{hint}</p>}
        <p className="mt-1 text-xs text-ink-3">Missing data is not a sign of low risk. Ask the promoter for the record or check the official MahaRERA portal.</p>
      </div>
    </div>
  );
}

/** Label/value grid. */
export function Facts({ rows, cols = 2 }: { rows: [string, ReactNode][]; cols?: 1 | 2 }) {
  return (
    <dl className={`grid gap-x-8 ${cols === 2 ? "sm:grid-cols-2" : ""}`}>
      {rows.map(([k, v]) => (
        <div key={k} className="border-b border-line py-2.5">
          <dt className="text-xs text-ink-2">{k}</dt>
          <dd className="mt-0.5 text-sm font-medium text-ink">{val(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

export const thCls = "whitespace-nowrap border-b border-line bg-surface-2 px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-[0.08em] text-ink-2";
export const tdCls = "border-b border-line px-3 py-2 align-top";

/** Focusable, labelled horizontal scroll box for wide tables (axe: scrollable-region-focusable). */
export function TableBox({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} tabIndex={0} className="relative overflow-x-auto rounded-md border border-line focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
      {children}
    </div>
  );
}
