/**
 * Modules 17–19: risk assessment (public: bands, scores, coverage, cited signals), buyer due diligence (public) and
 * the final recommendation (signed-in team only). The public render never contains buy/hold wording: the verdict
 * lives only in module 19, which getProjectDossier() withholds for anonymous users.
 */
import type { ReactNode } from "react";
import { Badge, type BadgeTone } from "@/components/admin/Page";
import { ArrowRight, ShieldCheck } from "@/components/icons";
import { btn } from "@/components/ui";
import type { Citation, RiskItem } from "@/lib/dd/risk";
import { DATA_DISCLAIMER } from "@/lib/dd/source-label";
import { Band, DataCard, Disclaimer, DossierModule, fmtDate, linkCls, MAHARERA_ASSESSMENT_LABEL, Missing, MissingState, pct, scrub, type Modules } from "./primitives";

/** One citation: project-file evidence is cited as the MahaRERA assessment (team links to the record), else a URL or a database record. */
export function CiteChip({ c, team }: { c: Citation; team: boolean }) {
  if (c.kind === "url") return <a href={c.url} target="_blank" rel="noopener nofollow" className={linkCls}>{c.sourceName ?? "source"}</a>;
  if (c.kind === "file") {
    return team && c.fileId != null ? <a href={`/admin/source-files/${c.fileId}`} className={linkCls}>{MAHARERA_ASSESSMENT_LABEL}</a> : <span>{MAHARERA_ASSESSMENT_LABEL}</span>;
  }
  return <span>{c.table.replace(/_/g, " ")} record</span>;
}

export function Cites({ list, team }: { list: Citation[]; team: boolean }) {
  const seen = new Set<string>();
  const shown = (team ? list : list.filter((c) => c.kind !== "db")).filter((c) => {
    const k = c.kind === "file" ? "file" : c.kind === "url" ? c.url : `${c.table}:${c.ref}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  if (!shown.length) return <span className="text-ink-3">no citation recorded</span>;
  return (
    <>
      {shown.slice(0, 4).map((c, i) => (
        <span key={i}>{i > 0 && "; "}<CiteChip c={c} team={team} /></span>
      ))}
      {shown.length > 4 && `; +${shown.length - 4} more`}
    </>
  );
}

function CoverageBar({ value, label }: { value: number; label: string }) {
  const v = Math.max(0, Math.min(1, Number(value)));
  return (
    <span className="inline-flex items-center gap-2" title={label}>
      <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-surface-3"><span className="block h-full rounded-full bg-accent" style={{ width: `${v * 100}%` }} /></span>
      <span className="tabular-nums">{pct(v)}</span>
    </span>
  );
}

type RiskModule = Modules["riskAssessment"];
type Signal = { id: string; label: string; detail: string; known: boolean; risk: number | null; manualReview?: boolean; citations: Citation[] };

/* 17 */
export function RiskAssessmentModule({ m, team }: { m: RiskModule; team: boolean }) {
  if (m.status !== "ok") {
    return (
      <DossierModule n={13} id="m-risk" title="Risk assessment" aside={<Badge>Not available</Badge>}>
        <Disclaimer text={DATA_DISCLAIMER} />
        <MissingState reason={m.reason} hint="The assessment runs once the registration's source files are processed. Without it, no risk level is implied." />
      </DossierModule>
    );
  }
  const d = m.data;
  return (
    <DossierModule n={13} id="m-risk" title="Risk assessment"
      description="Eight categories, each scored 0–100 (higher means riskier). A category with no data scores 50, never 0. Coverage is the share of expected signals that were found."
      aside={<Band band={d.band}>score {Number(d.score).toFixed(1)}</Band>}>
      <Disclaimer text={DATA_DISCLAIMER} />
      <DataCard>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <div><dt className="text-xs text-ink-2">Overall band</dt><dd className="mt-1"><Band band={d.band} /></dd></div>
          <div><dt className="text-xs text-ink-2">Weighted score</dt><dd className="mt-1 font-display text-2xl font-semibold tabular-nums text-ink">{Number(d.score).toFixed(1)}<span className="text-sm font-normal text-ink-3"> / 100</span></dd></div>
          <div><dt className="text-xs text-ink-2">Data coverage score</dt><dd className="mt-1 font-display text-2xl font-semibold tabular-nums text-ink">{pct(d.coverage)}</dd></div>
          <div><dt className="text-xs text-ink-2">Assessed</dt><dd className="mt-1 text-sm font-medium text-ink">{fmtDate("computedAt" in d ? (d.computedAt as string) : d.asOf) ?? "—"}</dd></div>
        </dl>
        <p className="mt-3 text-xs text-ink-3">Coverage is shown separately from the score: a low score with low coverage is not a sign of low risk.</p>
      </DataCard>
      <ol className="space-y-3">
        {d.categories.map((c) => {
          const signals: Signal[] = "signals" in c ? (c.signals as Signal[]) : [];
          const findings = "findings" in c ? (c as { findings: { label: string; detail: string; citations: Citation[] }[] }).findings : [];
          const shown: Signal[] = team ? signals : findings.map((f, i) => ({ id: String(i), label: f.label, detail: f.detail, known: true, risk: null, citations: f.citations }));
          return (
            <li key={c.key} className="rounded-lg border border-line bg-surface shadow-xs" data-risk-category={c.key}>
              <details className="group">
                <summary className="tap flex cursor-pointer list-none flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4 [&::-webkit-details-marker]:hidden">
                  <span className="min-w-0">
                    <span className="block font-semibold text-ink">{c.label}</span>
                    <span className="text-xs text-ink-2">Weight {Math.round(Number(c.weight) * 100)}% · {shown.length} signal{shown.length === 1 ? "" : "s"}{team ? "" : " found"}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-3 text-sm">
                    <Band band={c.band} />
                    <span className="tabular-nums text-ink"><span className="sr-only">Score </span>{Number(c.score).toFixed(0)}<span className="text-ink-3">/100</span></span>
                    <CoverageBar value={c.coverage} label={`Coverage ${pct(c.coverage)}`} />
                  </span>
                </summary>
                <div className="border-t border-line px-4 pb-4 pt-2">
                  {shown.length ? (
                    <ul className="divide-y divide-line text-sm">
                      {shown.map((s) => (
                        <li key={s.id} className="py-2">
                          <p className="flex flex-wrap items-baseline gap-x-2">
                            <span className="font-medium text-ink">{s.label}</span>
                            {team && (s.known ? <span className="text-xs tabular-nums text-ink-2">risk {s.risk}</span> : <Badge>Unknown: scored 50</Badge>)}
                            {team && s.manualReview && <Badge tone="indicative">Manual review</Badge>}
                          </p>
                          <p className="mt-0.5 text-ink-2">{scrub(s.detail)}</p>
                          <p className="mt-0.5 text-xs text-ink-3">Source: <Cites list={s.citations} team={team} /></p>
                        </li>
                      ))}
                    </ul>
                  ) : <p className="text-sm"><Missing>No signal in this category could be read from the sources; it scores 50 (unknown), not low.</Missing></p>}
                </div>
              </details>
            </li>
          );
        })}
      </ol>
    </DossierModule>
  );
}

/* 18 */
export function BuyerDueDiligenceModule({ m, team }: { m: Modules["buyerDueDiligence"]; team: boolean }) {
  return (
    <DossierModule n={14} id="m-buyer" title="Buyer due diligence" description="What a buyer should obtain or check before paying, based on the gaps and risks found." aside={m.status === "ok" ? <Badge tone="info">{m.data.buyerActions.length} action{m.data.buyerActions.length === 1 ? "" : "s"}</Badge> : <Badge>Not available</Badge>}>
      <Disclaimer text={DATA_DISCLAIMER} />
      {m.status === "ok" ? (
        <div className="grid gap-4 md:grid-cols-2">
          <DataCard>
            <h3 className="font-display text-[17px] font-semibold text-ink">Buyer actions</h3>
            {m.data.buyerActions.length ? (
              <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-sm text-ink">{m.data.buyerActions.map((a, i) => <li key={i}>{a}</li>)}</ol>
            ) : <p className="mt-2 text-sm text-ink-2">No specific action generated. Standard checks still apply: title search, approvals and the agreement for sale.</p>}
          </DataCard>
          <DataCard>
            <h3 className="font-display text-[17px] font-semibold text-ink">Missing documents</h3>
            {m.data.missingDocuments.length ? (
              <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-ink">{m.data.missingDocuments.map((x, i) => <li key={i}>{x.document}</li>)}</ul>
            ) : <p className="mt-2 text-sm text-ink-2">None flagged from the source files. Documents not listed on MahaRERA can still be missing.</p>}
          </DataCard>
          {team && m.data.manualReview && m.data.manualReview.length > 0 && (
            <DataCard className="md:col-span-2">
              <h3 className="font-display text-[17px] font-semibold text-ink">Manual-review items <span className="font-sans text-xs font-normal text-ink-3">(team only)</span></h3>
              <RiskList items={m.data.manualReview} team={team} />
            </DataCard>
          )}
        </div>
      ) : (
        <MissingState reason={m.reason} />
      )}
    </DossierModule>
  );
}

function RiskList({ items, team, ordered }: { items: RiskItem[]; team: boolean; ordered?: boolean }) {
  if (!items.length) return <p className="mt-2 text-sm text-ink-2">None.</p>;
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag className={`mt-2 space-y-2 text-sm ${ordered ? "list-decimal pl-5" : ""}`}>
      {items.map((r, i) => (
        <li key={`${r.signalId}-${i}`}>
          <span className="text-ink">{scrub(r.text)}</span>
          <span className="block text-xs text-ink-3">Risk {r.risk} · source: <Cites list={r.citations} team={team} /></span>
        </li>
      ))}
    </Tag>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <DataCard><h3 className="font-display text-[17px] font-semibold text-ink">{title}</h3>{children}</DataCard>;
}

const VERDICT_TONE: Record<string, BadgeTone> = { BUY: "verified", "BUY WITH CAUTION": "indicative", HOLD: "info", "DO NOT BUY": "danger" };

/* 19 */
/**
 * `publicView`: an admin made this module public (lib/access); the public copy has no manual-checks link, and its
 * citations hide internal records (Cites with team=false).
 */
export function FinalRecommendationModule({ m, team, reraId, manualReview, publicView = false }: { m: Modules["finalRecommendation"]; team: boolean; reraId: string | null; manualReview?: RiskItem[]; publicView?: boolean }) {
  if (!team && !publicView) {
    return (
      <DossierModule n={15} id="m-final" title="Final recommendation" aside={<Badge>Team only</Badge>}>
        <div className="flex gap-3 rounded-lg border border-line bg-surface-2 p-4 text-sm" data-state="team-only">
          <ShieldCheck size={24} aria-hidden className="shrink-0 text-ink-3" />
          <p className="text-ink-2">Available to the Vantique team. Ask us about this project using the enquiry form.</p>
        </div>
      </DossierModule>
    );
  }
  if (m.status !== "ok") {
    return <DossierModule n={15} id="m-final" title="Final recommendation" aside={team ? <Badge>Team only</Badge> : <Badge>Not available</Badge>}><MissingState reason={m.reason} /></DossierModule>;
  }
  const d = m.data;
  return (
    <DossierModule n={15} id="m-final" title="Final recommendation"
      description={team
        ? "Visible to signed-in team members only. Deterministic rules from the risk engine; every item cites the MahaRERA assessment or its source URL."
        : "Deterministic rules from the risk engine; every item cites the MahaRERA assessment or its source URL."}
      aside={team ? <Badge tone="accent">Team only</Badge> : undefined}>
      <Disclaimer text={DATA_DISCLAIMER} />
      <DataCard className="border-l-4 border-l-accent">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.08em] text-ink-2">Verdict</p>
            <p className="mt-1" data-verdict={d.verdict}><Badge tone={VERDICT_TONE[d.verdict] ?? "neutral"}><span className="text-sm font-semibold">{d.verdict}</span></Badge></p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm text-ink-2">
            <Band band={d.band}>score {Number(d.score).toFixed(1)}</Band>
            <span>Coverage <span className="tabular-nums font-medium text-ink">{pct(d.coverage)}</span></span>
          </div>
        </div>
        <h3 className="mt-4 text-sm font-semibold text-ink">Reasons</h3>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-ink" data-verdict-reasons>{d.reasons.map((r, i) => <li key={i}>{scrub(r)}</li>)}</ul>
        {team && reraId && (
          <a href={`/admin/rera/${reraId}/checks`} className={btn({ variant: "secondary", size: "sm", className: "mt-4" })}>
            Record manual checks <ArrowRight size={16} aria-hidden />
          </a>
        )}
      </DataCard>
      <div className="grid gap-4 md:grid-cols-2">
        <Section title={`Deal-breakers (${d.dealBreakers.length})`}><RiskList items={d.dealBreakers} team={team} /></Section>
        <Section title={`Critical issues (${d.criticalIssues.length})`}><RiskList items={d.criticalIssues} team={team} /></Section>
        <Section title="Ranked risks"><RiskList items={d.rankedRisks} team={team} ordered /></Section>
        <Section title="Positives"><RiskList items={d.positives} team={team} /></Section>
        <Section title="Financial risks"><RiskList items={d.financialRisks} team={team} /></Section>
        <Section title="Legal risks"><RiskList items={d.legalRisks} team={team} /></Section>
        {manualReview && <Section title="Manual-review items"><RiskList items={manualReview} team={team} /></Section>}
      </div>
    </DossierModule>
  );
}
