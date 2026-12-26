/**
 * Due-diligence risk engine — docs/DUE_DILIGENCE_SPEC.md §4. Pure, deterministic, unit-tested.
 *
 * Model
 *  - Each category has a fixed list of signals. A signal is either KNOWN (risk 0–100, higher = riskier) or UNKNOWN.
 *  - Category score = weighted mean over its signals where every UNKNOWN signal counts as 50 (never 0), then raised to
 *    the highest `floor` of any triggered signal (a single severe fact cannot be averaged away).
 *    A category with no known signal therefore scores exactly 50.
 *  - Category coverage = Σ weight·coverage(known signals) / Σ weight (partial data, e.g. rows hidden by the banner,
 *    counts as coverage 0.5).
 *  - Total = Σ category weight × category score; coverage = weighted mean of category coverage.
 *  - Bands: 0–19 Low, 20–39 Moderate, 40–59 High, 60–79 Very High, 80–100 Critical.
 *  - Verdict: any deal-breaker → DO NOT BUY. Otherwise the table (score < 20 & coverage ≥ 0.7 → BUY; < 40 & ≥ 0.5 →
 *    BUY WITH CAUTION; ≥ 60 → DO NOT BUY; everything else, including coverage < 0.5, → HOLD), then capped at HOLD when
 *    a critical legal finding is not yet reviewed or the encumbrance detail is hidden (unreadable) on the page.
 *  - Because unknowns count as 50 and BUY needs coverage ≥ 0.7, missing data can never produce a Low/BUY result.
 * Signal rules are listed next to each signal below; every risk/positive carries its citation (file + tile or URL).
 */
import { createHash } from "node:crypto";

export const RISK_ENGINE_VERSION = "dd-risk-1.4"; // 1.4: citations show the MahaRERA manual-assessment label; 1.3: ongoing unreviewed case → HOLD; 1.2: unreviewed High legal → HOLD; 1.1: severe-category HOLD cap; BUY needs MCA charges + recorded court search

export type Citation = { kind: "file"; fileId: number | null; file: string; tile: string | number | null } | { kind: "url"; url: string; sourceName: string | null; fetchedAt: string | null } | { kind: "db"; table: string; ref: string };

export type Tri = boolean | null;

export type Finding = {
  id: number; title: string; nature: "allegation" | "pending" | "established" | "informational"; severity: "info" | "low" | "medium" | "high" | "critical";
  adverse: boolean; reviewStatus: "pending" | "accepted" | "rejected"; findingType: string; sourceUrl: string | null; sourceName: string;
};
export type LegalRecord = { forum: string; caseType: string | null; caseNo: string; status: string | null; sourceUrl: string | null; insolvency: "cirp" | "liquidation" | null };

export type RiskInputs = {
  reraId: string;
  /** "Today" (yyyy-mm-dd) — only used to decide whether a completion date has passed. */
  asOf: string;
  registration: { status: string | null; pageStatus: string | null; extensionCount: number | null; extensionInferred: boolean };
  land: {
    landownerTypes: string[] | null; thirdPartyLandowner: Tri; titleReportPresent: Tri; ctsPresent: Tri;
    conveyanceDone: Tri; ownershipConflicts: number | null; promoterChange: Tri;
  };
  legal: {
    litigationDeclared: Tri; litigationCases: number | null; openLitigationCases: number | null;
    complaintsAgainst: number | null; complaintsAgainstOpen: number | null; complaintsByPromoter: number | null; complaintsAmbiguous: number | null;
    appealsAgainst: number | null; regulatoryActions: number | null; legalRecords: LegalRecord[] | null; unresolvedConflicts: number | null;
    /** Adverse legal rows from the project files (declared cases, complaints/appeals against the promoter) still awaiting team review. */
    unreviewedLegal?: number | null;
  };
  promoter: { insolvencyScreened: boolean; openCharges: number | null; otherProjectsTotal: number | null; otherProjectsLapsed: number | null };
  approvals: { ccRows: number | null; ccWithDetails: number | null; layoutApproval: Tri; buildingPlanApproval: Tri };
  construction: { originalCompletion: string | null; revisedCompletion: string | null; revisedApplicable: boolean | null; completed: Tri };
  encumbrance: { declared: Tri; detailState: "present" | "empty" | "hidden" | null; rows: number | null; notInCersai: number | null; promoterChargesOpen: number | null };
  buildings: {
    buildingRows: number | null; unitRows: number | null; unitsTotal: number | null; parkingRows: number | null; parkingTotal: number | null;
    hiddenRows: number; unitTotalsConsistent: Tri;
  };
  location: { status: "verified" | "geocoded" | "candidate" | "invalid" | "missing" | null; sharedCoordinate: boolean; crz: Tri; flood: Tri };
  findings: Finding[];
  /** Citations per signal id (or per section key: basic, land, legal, …). */
  citations: Record<string, Citation[]>;
};

export const CATEGORIES = [
  { key: "land_title", label: "Land & title", weight: 0.2 },
  { key: "legal", label: "Legal & litigation", weight: 0.2 },
  { key: "promoter_financial", label: "Promoter financial health", weight: 0.15 },
  { key: "regulatory", label: "Regulatory approvals", weight: 0.15 },
  { key: "construction", label: "Construction & possession", weight: 0.1 },
  { key: "encumbrance", label: "Financial encumbrances", weight: 0.1 },
  { key: "building_units", label: "Building / unit / parking", weight: 0.05 },
  { key: "location", label: "Location & environment", weight: 0.05 },
] as const;
export type CategoryKey = (typeof CATEGORIES)[number]["key"];

export type Band = "Low" | "Moderate" | "High" | "Very High" | "Critical";
export type Verdict = "BUY" | "BUY WITH CAUTION" | "HOLD" | "DO NOT BUY";

export type SignalResult = {
  id: string; category: CategoryKey; label: string; weight: number; known: boolean; risk: number | null; coverage: number;
  floor?: number; detail: string; positive?: string; missingDocument?: string; buyerAction?: string; financial?: boolean; legal?: boolean;
  manualReview?: boolean; citations: Citation[];
};

export type CategoryResult = { key: CategoryKey; label: string; weight: number; score: number; band: Band; coverage: number; signals: SignalResult[] };

export type RiskItem = { signalId: string; category: CategoryKey; text: string; risk: number; citations: Citation[] };

export type RiskReport = {
  engineVersion: string; reraId: string; asOf: string;
  totalScore: number; band: Band; coverage: number; verdict: Verdict; verdictReasons: string[];
  categories: CategoryResult[];
  dealBreakers: RiskItem[]; criticalIssues: RiskItem[]; rankedRisks: RiskItem[]; positives: RiskItem[];
  missingDocuments: { document: string; signalId: string }[]; financialRisks: RiskItem[]; legalRisks: RiskItem[];
  buyerActions: string[]; manualReview: RiskItem[];
};

/* ------------------------------------------------------------------ tables */

export function bandFor(score: number): Band {
  if (score < 20) return "Low";
  if (score < 40) return "Moderate";
  if (score < 60) return "High";
  if (score < 80) return "Very High";
  return "Critical";
}

/** Verdict table (no deal-breaker, no cap). Score ≥ 60 → DO NOT BUY even at low coverage (the conservative reading). */
export function verdictFor(score: number, coverage: number): Verdict {
  if (score >= 60) return "DO NOT BUY";
  if (coverage < 0.5) return "HOLD";
  if (score < 20 && coverage >= 0.7) return "BUY";
  if (score < 40 && coverage >= 0.5) return "BUY WITH CAUTION";
  return "HOLD";
}

const RANK: Record<Verdict, number> = { BUY: 0, "BUY WITH CAUTION": 1, HOLD: 2, "DO NOT BUY": 3 };
/** "At best HOLD": never better than HOLD, DO NOT BUY stays. */
export const capAtHold = (v: Verdict): Verdict => (RANK[v] < RANK.HOLD ? "HOLD" : v);

/* ------------------------------------------------------------------ helpers */

const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (n: number, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, n));

export function monthsBetween(a: string, b: string): number {
  const [ya, ma, da] = a.split("-").map(Number);
  const [yb, mb, db] = b.split("-").map(Number);
  return (yb - ya) * 12 + (mb - ma) + (db - da) / 30;
}

type Def = Omit<SignalResult, "category" | "citations" | "coverage" | "known"> & { coverage?: number; known?: boolean };
const unknown = (id: string, label: string, weight: number, detail: string, extra: Partial<Def> = {}): Def => ({ id, label, weight, risk: null, known: false, detail, ...extra });
const known = (id: string, label: string, weight: number, risk: number, detail: string, extra: Partial<Def> = {}): Def => ({ id, label, weight, risk: clamp(risk), known: true, detail, ...extra });

const INSOLVENCY_RE = /\b(cirp|corporate insolvency|insolvency resolution|admission|admitted|section 7|section 9|section 10|moratorium)\b/i;
const LIQUIDATION_RE = /\bliquidat/i;

/** Classify an accepted IBBI / NCLT record of the promoter. */
export function insolvencyOf(r: { forum: string; caseType: string | null; status: string | null }): "cirp" | "liquidation" | null {
  if (r.forum !== "ibbi" && r.forum !== "nclt") return null;
  const t = `${r.caseType ?? ""} ${r.status ?? ""}`;
  if (/withdraw|dismiss|closed|set aside|disposed/i.test(r.status ?? "") && !LIQUIDATION_RE.test(t)) return null;
  if (LIQUIDATION_RE.test(t)) return "liquidation";
  if (INSOLVENCY_RE.test(t)) return "cirp";
  return null;
}

const OPEN_STATUS_RE = /(pending|hearing|scheduled|bench|submitted|ongoing|filed|registered|admitted|in progress|roznama)/i;
export const isOpenStatus = (s: string | null | undefined) => !!s && OPEN_STATUS_RE.test(s) && !/order approved|disposed|closed|withdrawn|dismissed/i.test(s);

/* ------------------------------------------------------------------ signals */

/** All signal rules. Weights are relative within the category. */
export function evaluateSignals(i: RiskInputs): SignalResult[] {
  const out: SignalResult[] = [];
  const cite = (id: string, ...keys: string[]) => [...(i.citations[id] ?? []), ...keys.flatMap((k) => i.citations[k] ?? [])];
  const add = (category: CategoryKey, d: Def, ...citeKeys: string[]) =>
    out.push({ ...d, category, known: d.known ?? d.risk != null, coverage: d.risk == null ? 0 : d.coverage ?? 1, citations: cite(d.id, ...citeKeys) });

  /* ---- Land & title ---- */
  {
    const L = i.land;
    // landowner_type: promoter only → 10; third-party landowner / JDA → 60; unknown → unknown.
    add("land_title", L.thirdPartyLandowner == null
      ? unknown("landowner_type", "Landowner type", 3, "Landowner type is not available.", { buyerAction: "Ask the promoter for the development agreement / land ownership documents." })
      : L.thirdPartyLandowner
        ? known("landowner_type", "Landowner type", 3, 60, `Land is held with a third-party landowner (${(L.landownerTypes ?? []).join(", ") || "landowner rows present"}), typically a JDA.`, { buyerAction: "Obtain the development agreement / JDA and the landowner's consent and share terms." })
        : known("landowner_type", "Landowner type", 3, 10, "The promoter is the landowner.", { positive: "Promoter is the landowner (no third-party landowner)." }), "landowners");
    // title_report: present → 5; absent → 80 (missing document).
    add("land_title", L.titleReportPresent == null
      ? unknown("title_report", "Legal Title Report", 3, "Promoter document list not available.")
      : L.titleReportPresent
        ? known("title_report", "Legal Title Report", 3, 5, "A Legal Title Report is uploaded on MahaRERA.", { positive: "Legal Title Report is on file with MahaRERA." })
        : known("title_report", "Legal Title Report", 3, 80, "No Legal Title Report is uploaded on MahaRERA.", { missingDocument: "Legal Title Report", buyerAction: "Obtain a title search report (30 years) from an independent advocate." }), "promoterDocuments");
    // cts_survey: present → 5; absent → 60.
    add("land_title", L.ctsPresent == null
      ? unknown("cts_survey", "CTS / survey number", 1, "CTS / survey number not available.")
      : L.ctsPresent
        ? known("cts_survey", "CTS / survey number", 1, 5, "CTS / survey number is declared.")
        : known("cts_survey", "CTS / survey number", 1, 60, "No CTS / survey number is declared.", { buyerAction: "Ask for the 7/12 extract or property card with the CTS / survey number." }), "land");
    // conveyance: done → 0; due (completed) but not done → 50; not yet due → 20; unknown → unknown.
    add("land_title", L.conveyanceDone == null
      ? unknown("conveyance", "Conveyance", 1, "Conveyance status not available.")
      : L.conveyanceDone
        ? known("conveyance", "Conveyance", 1, 0, "Conveyance to the society / legal entity is recorded.", { positive: "Conveyance is recorded." })
        : known("conveyance", "Conveyance", 1, i.construction.completed ? 50 : 20, i.construction.completed ? "Project is completed but no conveyance is recorded." : "Conveyance is not yet due (project not completed).",
          i.construction.completed ? { buyerAction: "Confirm the timeline for conveyance / deemed conveyance to the society." } : {}), "conveyance");
    // ownership_conflicts: unresolved cross-file conflicts on land / ownership fields → 70 (manual review); none → 0.
    add("land_title", L.ownershipConflicts == null
      ? unknown("ownership_conflicts", "Cross-file ownership conflicts", 2, "No captures to compare.")
      : L.ownershipConflicts > 0
        ? known("ownership_conflicts", "Cross-file ownership conflicts", 2, 70, `${L.ownershipConflicts} unresolved conflict(s) on land / ownership fields between captures or sources.`, { manualReview: true, buyerAction: "Resolve the conflicting land / ownership values against the original documents." })
        : known("ownership_conflicts", "Cross-file ownership conflicts", 2, 0, "No conflicting land / ownership values between captures."));
    // promoter_change: complaint respondents name a different company → 50, informational, manual review; never established.
    add("land_title", L.promoterChange == null
      ? unknown("promoter_change", "Promoter change", 1, "No complaint parties to compare.")
      : L.promoterChange
        ? known("promoter_change", "Promoter change", 1, 50, "Complaint respondents name a different company from the current promoter (possible change of promoter; informational, not established).", { manualReview: true, legal: true, buyerAction: "Ask how the project passed from the earlier company to the current promoter (MahaRERA change-of-promoter order, consents)." })
        : known("promoter_change", "Promoter change", 1, 0, "Complaint parties match the current promoter."), "complaints");
  }

  /* ---- Legal & litigation ---- */
  {
    const G = i.legal;
    // litigation_declared: No → 0; Yes → 40 + 5 per case + 10 per open case (cap 85).
    add("legal", G.litigationDeclared == null
      ? unknown("litigation_declared", "Litigation declared by promoter", 3, "Litigation declaration not available.")
      : G.litigationDeclared
        ? known("litigation_declared", "Litigation declared by promoter", 3, Math.min(85, 40 + 5 * (G.litigationCases ?? 0) + 10 * (G.openLitigationCases ?? 0)),
          `Promoter declares litigation (${G.litigationCases ?? "unknown number of"} case(s), ${G.openLitigationCases ?? 0} open).`, { legal: true, buyerAction: "Obtain copies and current status of every declared case from the promoter / court websites." })
        : known("litigation_declared", "Litigation declared by promoter", 3, 0, "Promoter declares no litigation.", { positive: "No litigation declared on MahaRERA." }), "litigation");
    // complaints_against: 0 → 0; n → 20 + 8n + 10 per open (cap 85).
    add("legal", G.complaintsAgainst == null
      ? unknown("complaints_against", "MahaRERA complaints against the promoter", 3, "Complaint list not available.")
      : G.complaintsAgainst > 0
        ? known("complaints_against", "MahaRERA complaints against the promoter", 3, Math.min(85, 20 + 8 * G.complaintsAgainst + 10 * (G.complaintsAgainstOpen ?? 0)),
          `${G.complaintsAgainst} MahaRERA complaint(s) against the promoter, ${G.complaintsAgainstOpen ?? 0} open.`, { legal: true, buyerAction: "Read the MahaRERA complaint orders (delay / refund / quality issues) before booking." })
        : known("complaints_against", "MahaRERA complaints against the promoter", 3, 0, "No MahaRERA complaints against the promoter.", { positive: "No MahaRERA complaints against the promoter." }), "complaints");
    // dispute_volume: complaints filed BY the promoter (informational; small signal; never a deal-breaker): 0 → 0; n → min(30, 5 + 2n).
    add("legal", G.complaintsByPromoter == null
      ? unknown("dispute_volume", "Complaints filed by the promoter", 1, "Complaint list not available.")
      : known("dispute_volume", "Complaints filed by the promoter", 1, G.complaintsByPromoter > 0 ? Math.min(30, 5 + 2 * G.complaintsByPromoter) : 0,
        G.complaintsByPromoter > 0 ? `${G.complaintsByPromoter} complaint(s) filed by the promoter against allottees (dispute volume; informational).` : "No complaints filed by the promoter."), "complaints");
    // ambiguous complaint parties → manual review (does not raise risk by itself).
    if (G.complaintsAmbiguous) {
      add("legal", known("complaints_ambiguous", "Complaints with unclear parties", 0.5, 40, `${G.complaintsAmbiguous} complaint(s) where neither party clearly matches the promoter.`, { manualReview: true }), "complaints");
    }
    // appeals_against: 0 → 0; n → 30 + 15n (cap 80).
    add("legal", G.appealsAgainst == null
      ? unknown("appeals", "Appellate tribunal appeals", 2, "Appeal list not available.")
      : G.appealsAgainst > 0
        ? known("appeals", "Appellate tribunal appeals", 2, Math.min(80, 30 + 15 * G.appealsAgainst), `${G.appealsAgainst} appeal(s) before the MahaRERA Appellate Tribunal involving the promoter.`, { legal: true })
        : known("appeals", "Appellate tribunal appeals", 2, 0, "No appeals before the Appellate Tribunal."), "appeals");
    // regulatory_actions: suo-motu complaints / non-compliance notices: 0 → 0; n → min(80, 50 + 10n).
    add("legal", G.regulatoryActions == null
      ? unknown("regulatory_actions", "MahaRERA suo-motu / non-compliance", 1, "Not available.")
      : G.regulatoryActions > 0
        ? known("regulatory_actions", "MahaRERA suo-motu / non-compliance", 1, Math.min(80, 50 + 10 * G.regulatoryActions), `${G.regulatoryActions} MahaRERA suo-motu complaint(s) or non-compliance record(s).`, { legal: true })
        : known("regulatory_actions", "MahaRERA suo-motu / non-compliance", 1, 0, "No MahaRERA suo-motu actions or non-compliance records."), "nonCompliance");
    // legal_records: accepted NCLT/IBBI/court records about the promoter (non-insolvency): any → 65; none → 0; not screened → unknown.
    const recs = (G.legalRecords ?? []).filter((r) => !r.insolvency);
    add("legal", G.legalRecords == null
      ? unknown("legal_records", "Court / tribunal records (accepted matches)", 2, "Promoter has not been screened against legal sources.", { buyerAction: "Search eCourts, Bombay HC and NCLT for the promoter (manual; CAPTCHA-gated)." })
      : recs.length
        ? known("legal_records", "Court / tribunal records (accepted matches)", 2, 65, `${recs.length} accepted court / tribunal record(s) about the promoter.`, { legal: true })
        : known("legal_records", "Court / tribunal records (accepted matches)", 2, 0, "No accepted court / tribunal records about the promoter in the automatically screened sources (IBBI only; eCourts / Bombay HC / NCLT need a manual search).", { coverage: 0.5, buyerAction: "Search eCourts, Bombay HC and NCLT for the promoter (manual; CAPTCHA-gated)." }), "legal_records");
    // unresolved_conflicts: open conflict_log rows for this registration: 0 → 0; n → min(60, 15 + 5n).
    add("legal", G.unresolvedConflicts == null
      ? unknown("unresolved_conflicts", "Unresolved data conflicts", 1, "Not available.")
      : known("unresolved_conflicts", "Unresolved data conflicts", 1, G.unresolvedConflicts > 0 ? Math.min(60, 15 + 5 * G.unresolvedConflicts) : 0,
        G.unresolvedConflicts > 0 ? `${G.unresolvedConflicts} unresolved conflict(s) between sources.` : "No unresolved conflicts between sources.", G.unresolvedConflicts > 0 ? { manualReview: true } : {}), "conflicts");
    // research findings (accepted): established + adverse → 100 (deal-breaker); pending/allegation → 50; informational → 10.
    const acc = i.findings.filter((f) => f.reviewStatus === "accepted" && f.findingType !== "insolvency");
    if (acc.length) {
      const worst = acc.some((f) => f.nature === "established" && f.adverse) ? 100 : acc.some((f) => f.nature === "pending" || f.nature === "allegation") ? 50 : 10;
      add("legal", known("research_findings", "External research findings", 2, worst, acc.map((f) => `${f.title} (${f.nature})`).join("; "), { legal: true, floor: worst === 100 ? 80 : undefined }));
      out[out.length - 1].citations.push(...acc.map((f): Citation => f.sourceUrl ? { kind: "url", url: f.sourceUrl, sourceName: f.sourceName, fetchedAt: null } : { kind: "db", table: "research_findings", ref: String(f.id) }));
    }
  }

  /* ---- Promoter financial health ---- */
  {
    const P = i.promoter;
    const ins = (i.legal.legalRecords ?? []).find((r) => r.insolvency) ?? null;
    const insFinding = i.findings.find((f) => f.reviewStatus === "accepted" && f.findingType === "insolvency" && f.nature === "established");
    // insolvency: CIRP / liquidation → 100 (deal-breaker); screened clean → 0; not screened → unknown.
    add("promoter_financial", ins || insFinding
      ? known("insolvency", "Insolvency (IBBI / NCLT)", 4, 100, ins ? `Promoter is under ${ins.insolvency === "liquidation" ? "liquidation" : "CIRP"} (${ins.caseType ?? ins.forum} ${ins.caseNo}).` : `Promoter insolvency: ${insFinding!.title}.`, { floor: 90, financial: true })
      : P.insolvencyScreened
        ? known("insolvency", "Insolvency (IBBI / NCLT)", 4, 0, "No IBBI insolvency or liquidation record for the promoter.", { positive: "Promoter not found in IBBI insolvency / liquidation lists." })
        : unknown("insolvency", "Insolvency (IBBI / NCLT)", 4, "Promoter not screened against IBBI lists.", { buyerAction: "Check the promoter on ibbi.gov.in (public announcements, claims)." }), "legal_records");
    // charges: open MCA charges on the promoter company: 0 → 0; n → min(70, 30 + 10n); unknown (MCA is manual-only) → unknown.
    add("promoter_financial", P.openCharges == null
      ? unknown("charges", "Registered charges (MCA)", 2, "MCA charges not captured (manual-only source).", { buyerAction: "Check MCA charges on the promoter company (index of charges)." })
      : P.openCharges > 0
        ? known("charges", "Registered charges (MCA)", 2, Math.min(70, 30 + 10 * P.openCharges), `${P.openCharges} open charge(s) on the promoter company.`, { financial: true })
        : known("charges", "Registered charges (MCA)", 2, 0, "No open charges on the promoter company."), "promoter_charges");
    // other_projects_lapsed: share of the promoter's other registrations that lapsed: risk = 10 + 150 × share (cap 90); none → 20 (no track record).
    add("promoter_financial", P.otherProjectsTotal == null
      ? unknown("track_record", "Promoter's other projects", 2, "Promoter not linked.")
      : P.otherProjectsTotal === 0
        ? known("track_record", "Promoter's other projects", 2, 20, "No other MahaRERA registrations for this promoter (no track record).")
        : (P.otherProjectsLapsed ?? 0) > 0
          ? known("track_record", "Promoter's other projects", 2, Math.min(90, 10 + 150 * ((P.otherProjectsLapsed ?? 0) / P.otherProjectsTotal)), `${P.otherProjectsLapsed} of ${P.otherProjectsTotal} other registration(s) of this promoter lapsed.`, { financial: true })
          : known("track_record", "Promoter's other projects", 2, 5, `None of the promoter's ${P.otherProjectsTotal} other registration(s) lapsed.`, { positive: `Promoter's ${P.otherProjectsTotal} other MahaRERA project(s): none lapsed.` }), "registry");
  }

  /* ---- Regulatory approvals ---- */
  {
    const st = (i.registration.pageStatus ?? i.registration.status ?? "").toLowerCase();
    const revoked = /revok|deregist/.test(st);
    // registration_status: revoked/deregistered → 100 (deal-breaker); lapsed → 85 (floor 70); abeyance → 70; active/ongoing → 10; completed → 0.
    add("regulatory", !st || st === "unknown"
      ? unknown("registration_status", "Registration status", 3, "Registration status not available.")
      : revoked ? known("registration_status", "Registration status", 3, 100, "MahaRERA registration is revoked / deregistered.", { floor: 90 })
        : /lapse/.test(st) ? known("registration_status", "Registration status", 3, 85, "MahaRERA registration has lapsed.", { floor: 70, buyerAction: "Do not pay until the registration is extended / restored by MahaRERA." })
          : /abeyance/.test(st) ? known("registration_status", "Registration status", 3, 70, "Registration is in abeyance.", { floor: 60 })
            : /complet/.test(st) ? known("registration_status", "Registration status", 3, 0, "Project is registered as completed.", { positive: "MahaRERA status: completed." })
              : known("registration_status", "Registration status", 3, 10, "Registration is active.", { positive: "MahaRERA registration is active." }), "basic");
    const A = i.approvals;
    // cc_na: rows with details → 10; rows without details → 40; none → 70.
    add("regulatory", A.ccRows == null
      ? unknown("cc_na", "Commencement Certificate / NA", 2, "CC / NA section not available.")
      : A.ccRows === 0
        ? known("cc_na", "Commencement Certificate / NA", 2, 70, "No CC / NA rows on MahaRERA.", { missingDocument: "Commencement Certificate", buyerAction: "Obtain the Commencement Certificate from the planning authority." })
        : (A.ccWithDetails ?? 0) > 0
          ? known("cc_na", "Commencement Certificate / NA", 2, 10, "CC / NA details are declared.", { positive: "Commencement Certificate details are declared." })
          : known("cc_na", "Commencement Certificate / NA", 2, 40, "CC / NA row present but its details are blank (document link only).", { buyerAction: "Download and read the CC from MahaRERA; check it covers the floors being sold." }), "ccNa");
    add("regulatory", A.layoutApproval == null
      ? unknown("layout_approval", "Layout approval", 1, "Technical documents not available.")
      : A.layoutApproval ? known("layout_approval", "Layout approval", 1, 5, "Layout approval is uploaded.", { positive: "Layout approval uploaded." })
        : known("layout_approval", "Layout approval", 1, 50, "No layout approval uploaded.", { missingDocument: "Layout approval" }), "technicalDocuments");
    add("regulatory", A.buildingPlanApproval == null
      ? unknown("building_plan", "Building plan approval", 2, "Technical documents not available.")
      : A.buildingPlanApproval ? known("building_plan", "Building plan approval", 2, 5, "Building plan approval is uploaded.", { positive: "Building plan approval uploaded." })
        : known("building_plan", "Building plan approval", 2, 60, "No building plan approval uploaded.", { missingDocument: "Building plan approval", buyerAction: "Obtain the sanctioned building plan / IOD." }), "technicalDocuments");
    // extensions: 0 → 0; 1 → 30; 2 → 50; ≥3 → 70.
    const ext = i.registration.extensionCount;
    add("regulatory", ext == null
      ? unknown("extensions", "Registration extensions", 1, "Extension history not available.")
      : known("extensions", "Registration extensions", 1, ext <= 0 ? 0 : ext === 1 ? 30 : ext === 2 ? 50 : 70,
        ext <= 0 ? "No registration extension." : `${i.registration.extensionInferred ? "At least " : ""}${ext} extension(s) of the completion date.`), "basic");
  }

  /* ---- Construction & possession ---- */
  {
    const C = i.construction;
    // delay: months between original and revised completion: 0 → 0; else 10 + 2.5/month (cap 80). No revised date (not applicable) → 0.
    if (!C.originalCompletion) add("construction", unknown("delay", "Completion delay", 2, "Original completion date not available."), "basic");
    else if (C.revisedApplicable === false || !C.revisedCompletion) add("construction", known("delay", "Completion delay", 2, 0, "No revised completion date (no extension of the completion date).", { positive: "Original completion date unchanged." }), "basic");
    else {
      const m = Math.max(0, monthsBetween(C.originalCompletion, C.revisedCompletion));
      add("construction", known("delay", "Completion delay", 2, m < 0.5 ? 0 : Math.min(80, 10 + 2.5 * m), m < 0.5 ? "Revised completion equals the original." : `Completion revised by ${Math.round(m)} month(s) (${C.originalCompletion} → ${C.revisedCompletion}).`, m >= 0.5 ? { buyerAction: "Get the possession date in the agreement for sale with a compensation clause." } : {}), "basic");
    }
    // deadline_passed: completed → 0; latest completion date passed and not completed → 90 (floor 70); otherwise 10.
    const deadline = C.revisedApplicable === false ? C.originalCompletion : C.revisedCompletion ?? C.originalCompletion;
    if (C.completed == null || !deadline) add("construction", unknown("deadline_passed", "Completion deadline", 2, "Status or completion date not available."), "basic");
    else if (C.completed) add("construction", known("deadline_passed", "Completion deadline", 2, 0, "Project is completed.", { positive: "Project is completed." }), "basic");
    else if (deadline < i.asOf) add("construction", known("deadline_passed", "Completion deadline", 2, 90, `Completion date ${deadline} has passed and the project is not completed.`, { floor: 70, buyerAction: "Verify construction progress on site and the latest QPR before paying." }), "basic");
    else add("construction", known("deadline_passed", "Completion deadline", 2, 10, `Completion date ${deadline} has not passed yet.`), "basic");
  }

  /* ---- Financial encumbrances ---- */
  {
    const E = i.encumbrance;
    // encumbrance: No → 5; Yes + rows → 45 (+10 if any not in CERSAI); Yes + rows hidden (unreadable) → 75 (verdict capped at HOLD);
    // Yes + table visibly empty → 100 (deal-breaker).
    add("encumbrance", E.declared == null
      ? unknown("encumbrance", "Encumbrance declared", 3, "Encumbrance declaration not available.")
      : !E.declared
        ? known("encumbrance", "Encumbrance declared", 3, 5, "Promoter declares no financial encumbrance.", { positive: "No financial encumbrance declared." })
        : E.detailState === "hidden"
          ? known("encumbrance", "Encumbrance declared", 3, 75, "Encumbrance declared \"Yes\"; the detail rows are not readable in the capture.", { coverage: 0.5, financial: true, manualReview: true, buyerAction: "Obtain lender/charge details; recapture the MahaRERA page with the banner closed." })
          : E.detailState === "empty"
            ? known("encumbrance", "Encumbrance declared", 3, 100, "Encumbrance declared \"Yes\" with no detail rows.", { floor: 90, financial: true, buyerAction: "Obtain the full encumbrance details and lender NOC before booking." })
            : known("encumbrance", "Encumbrance declared", 3, 45 + ((E.notInCersai ?? 0) > 0 ? 10 : 0), `Encumbrance declared: ${E.rows ?? 0} charge(s)${(E.notInCersai ?? 0) > 0 ? `, ${E.notInCersai} not in CERSAI` : ""}.`, { financial: true, buyerAction: "Get the lender's NOC for your unit (release from the project mortgage) before registration." }), "financialEncumbrance");
    add("encumbrance", E.promoterChargesOpen == null
      ? unknown("company_charges", "Charges on the project company", 1, "MCA charges not captured (manual-only source).")
      : known("company_charges", "Charges on the project company", 1, E.promoterChargesOpen > 0 ? 50 : 0, E.promoterChargesOpen > 0 ? `${E.promoterChargesOpen} open charge(s) on the company.` : "No open charges on the company.", E.promoterChargesOpen > 0 ? { financial: true } : {}), "promoter_charges");
  }

  /* ---- Building / unit / parking ---- */
  {
    const B = i.buildings;
    const partial = B.hiddenRows > 0 ? { coverage: 0.5 } : {};
    add("building_units", B.buildingRows == null ? unknown("buildings", "Building details", 1, "Building details not available.")
      : B.buildingRows > 0 ? known("buildings", "Building details", 1, 0, `${B.buildingRows} building(s) declared.`, partial)
        : known("buildings", "Building details", 1, 60, "No building rows declared."), "buildings");
    const hasUnits = (B.unitRows ?? 0) > 0 || (B.unitsTotal ?? 0) > 0;
    add("building_units", B.unitRows == null && B.unitsTotal == null ? unknown("units", "Unit table", 1, "Unit table not available.")
      : hasUnits ? known("units", "Unit table", 1, B.hiddenRows > 0 ? 20 : 0, B.hiddenRows > 0 ? `Unit table partly hidden (${B.hiddenRows} row(s)); totals ${B.unitsTotal ?? "n/a"}.` : `Unit table present${B.unitsTotal != null ? ` (${B.unitsTotal} units)` : ""}.`, partial)
        : known("units", "Unit table", 1, 60, "No unit rows declared."), "units");
    add("building_units", B.parkingRows == null ? unknown("parking", "Parking table", 1, "Parking table not available.")
      : B.parkingRows > 0 ? known("parking", "Parking table", 1, 0, "Parking table present.") : known("parking", "Parking table", 1, 40, "No parking rows declared."), "parking");
    // zero_parking: > 20 units and parking total 0 → 70.
    add("building_units", B.unitsTotal == null || B.parkingTotal == null ? unknown("zero_parking", "Parking vs units", 1, "Unit or parking totals not available.")
      : B.unitsTotal > 20 && B.parkingTotal === 0 ? known("zero_parking", "Parking vs units", 1, 70, `${B.unitsTotal} units but zero parking declared.`, { buyerAction: "Confirm in writing whether a parking space is allotted with your unit." })
        : known("zero_parking", "Parking vs units", 1, 0, `${B.parkingTotal} parking space(s) for ${B.unitsTotal} unit(s).`), "parking");
    add("building_units", B.unitTotalsConsistent == null ? unknown("unit_consistency", "Unit totals across captures", 1, "Only one capture.")
      : B.unitTotalsConsistent ? known("unit_consistency", "Unit totals across captures", 1, 0, "Unit totals agree across captures.")
        : known("unit_consistency", "Unit totals across captures", 1, 50, "Unit totals differ between captures.", { manualReview: true }), "units");
  }

  /* ---- Location & environment ---- */
  {
    const O = i.location;
    // coordinates: verified → 0; geocoded → 20; screenshot candidate (pending) → 30; shared by several registrations → 50; invalid / missing → unknown.
    add("location", O.sharedCoordinate
      ? known("coordinates", "Verified coordinates", 2, 50, "The page coordinates are identical to another registration's (suspect; not applied).", { manualReview: true })
      : O.status === "verified" ? known("coordinates", "Verified coordinates", 2, 0, "Location verified.", { positive: "Project location is verified." })
        : O.status === "geocoded" ? known("coordinates", "Verified coordinates", 2, 20, "Location is approximate (geocoded / candidate approved).")
          : O.status === "candidate" ? known("coordinates", "Verified coordinates", 2, 30, "MahaRERA coordinates pass the MMR / 2 km checks; awaiting approval.")
            : unknown("coordinates", "Verified coordinates", 2, O.status === "invalid" ? "Page coordinates are invalid (0,0 / outside MMR / far from the locality)." : "Coordinates missing.", { buyerAction: "Verify the site location on a visit (coordinates missing on MahaRERA)." }), "address");
    add("location", O.crz == null ? unknown("crz", "CRZ", 1, "CRZ layer not available.") : known("crz", "CRZ", 1, O.crz ? 70 : 0, O.crz ? "Site is inside a CRZ zone." : "Site is outside CRZ zones."));
    add("location", O.flood == null ? unknown("flood", "Flood risk", 1, "Flood layer not available.") : known("flood", "Flood risk", 1, O.flood ? 60 : 0, O.flood ? "Site is in a flood-prone area." : "Site is outside mapped flood areas."));
  }
  return out;
}

/* ------------------------------------------------------------------ assessment */

export function scoreCategory(key: CategoryKey, signals: SignalResult[]): CategoryResult {
  const def = CATEGORIES.find((c) => c.key === key)!;
  const own = signals.filter((s) => s.category === key);
  const totalW = own.reduce((a, s) => a + s.weight, 0);
  let score = 50, coverage = 0;
  if (totalW > 0) {
    score = own.reduce((a, s) => a + s.weight * (s.known && s.risk != null ? s.risk : 50), 0) / totalW;
    coverage = own.reduce((a, s) => a + s.weight * (s.known ? s.coverage : 0), 0) / totalW;
  }
  const floor = Math.max(0, ...own.filter((s) => s.known && s.floor != null).map((s) => s.floor!));
  score = Math.max(score, floor);
  return { key, label: def.label, weight: def.weight, score: r2(score), band: bandFor(score), coverage: r2(coverage), signals: own };
}

const item = (s: SignalResult, text = s.detail): RiskItem => ({ signalId: s.id, category: s.category, text, risk: s.risk ?? 50, citations: s.citations });

export function assess(i: RiskInputs): RiskReport {
  const signals = evaluateSignals(i);
  const categories = CATEGORIES.map((c) => scoreCategory(c.key, signals));
  const totalScore = r2(categories.reduce((a, c) => a + c.weight * c.score, 0));
  const coverage = r2(categories.reduce((a, c) => a + c.weight * c.coverage, 0));
  const by = (id: string) => signals.find((s) => s.id === id);

  // Deal-breakers (spec §4).
  const dealBreakers: RiskItem[] = [];
  const ins = by("insolvency");
  if (ins?.known && ins.risk === 100) dealBreakers.push(item(ins, `Deal-breaker: ${ins.detail}`));
  const reg = by("registration_status");
  if (reg?.known && reg.risk === 100) dealBreakers.push(item(reg, `Deal-breaker: ${reg.detail}`));
  const enc = by("encumbrance");
  if (enc?.known && enc.risk === 100) dealBreakers.push(item(enc, `Deal-breaker: ${enc.detail}`));
  const adverse = i.findings.filter((f) => f.reviewStatus === "accepted" && f.nature === "established" && f.adverse && f.findingType !== "insolvency");
  for (const f of adverse) {
    dealBreakers.push({ signalId: "research_findings", category: "legal", text: `Deal-breaker: established adverse finding — ${f.title}`, risk: 100,
      citations: [f.sourceUrl ? { kind: "url", url: f.sourceUrl, sourceName: f.sourceName, fetchedAt: null } : { kind: "db", table: "research_findings", ref: String(f.id) }] });
  }

  const reasons: string[] = [];
  let verdict: Verdict;
  if (dealBreakers.length) {
    verdict = "DO NOT BUY";
    reasons.push(`${dealBreakers.length} deal-breaker(s).`);
  } else {
    verdict = verdictFor(totalScore, coverage);
    reasons.push(`Score ${totalScore} (${bandFor(totalScore)}), coverage ${coverage}.`);
    const criticalPending = i.findings.filter((f) => f.reviewStatus === "pending" && (f.severity === "critical" || f.severity === "high") && f.findingType !== "location_check");
    if (criticalPending.length && RANK[verdict] < RANK.HOLD) {
      verdict = capAtHold(verdict);
      reasons.push(`${criticalPending.length} critical legal finding(s) not yet reviewed: at best HOLD.`);
    } else if (criticalPending.length) reasons.push(`${criticalPending.length} critical legal finding(s) not yet reviewed.`);
    if (enc?.known && enc.risk === 75) {
      if (RANK[verdict] < RANK.HOLD) verdict = capAtHold(verdict);
      reasons.push("Encumbrance declared but its detail is unreadable in the capture: at best HOLD.");
    }
    // Supervisor rule (2026-11-18): the weighted mean must not dilute a severe category (e.g. lapsed registration,
    // completion deadline passed) — any category at Very High or worse caps the verdict at HOLD.
    const severe = categories.filter((c) => c.score >= 60);
    if (severe.length && RANK[verdict] < RANK.HOLD) {
      verdict = capAtHold(verdict);
      reasons.push(`${severe.map((c) => `${c.label} is ${c.band}`).join("; ")}: at best HOLD.`);
    }
    // Supervisor rule: spec §11.20 — critical legal findings need manual review. A High-or-worse legal category whose
    // declared cases / complaints / appeals have not been reviewed by the team is at best HOLD.
    const legalCat = categories.find((c) => c.key === "legal")!;
    const unreviewed = i.legal.unreviewedLegal ?? 0;
    const openCases = i.legal.openLitigationCases ?? 0;
    if ((legalCat.score >= 40 || openCases > 0) && unreviewed > 0 && RANK[verdict] < RANK.HOLD) {
      verdict = capAtHold(verdict);
      reasons.push(`${openCases > 0 ? `${openCases} ongoing court case(s); ` : ""}Legal & litigation is ${legalCat.band} and ${unreviewed} declared case(s) / complaint(s) are not yet reviewed by the team: at best HOLD.`);
    }
    // Supervisor rule: BUY requires the checks that cannot be automated — MCA charges captured and a recorded
    // court-record search (eCourts / Bombay HC / NCLT, finding type 'court_search', accepted). Otherwise at best BUY WITH CAUTION.
    if (verdict === "BUY") {
      const chargesKnown = !!by("charges")?.known;
      const courtSearched = i.findings.some((f) => f.findingType === "court_search" && f.reviewStatus === "accepted");
      if (!chargesKnown || !courtSearched) {
        verdict = "BUY WITH CAUTION";
        reasons.push(`Manual checks outstanding (${[!chargesKnown && "MCA charges", !courtSearched && "court-record search"].filter(Boolean).join(", ")}): at best BUY WITH CAUTION.`);
      }
    }
  }

  const knownRisks = signals.filter((s) => s.known && (s.risk ?? 0) >= 40);
  const rankedRisks = knownRisks.slice().sort((a, b) => (b.risk ?? 0) * b.weight * catW(b.category) - (a.risk ?? 0) * a.weight * catW(a.category) || (b.risk ?? 0) - (a.risk ?? 0)).map((s) => item(s));
  const criticalIssues = signals.filter((s) => s.known && (s.risk ?? 0) >= 80).map((s) => item(s));
  const positives = signals.filter((s) => s.known && s.positive && (s.risk ?? 100) <= 10).map((s) => item(s, s.positive));
  const missingDocuments = signals.filter((s) => s.missingDocument).map((s) => ({ document: s.missingDocument!, signalId: s.id }));
  const unknownSignals = signals.filter((s) => !s.known);
  const buyerActions = [...new Set([
    ...rankedRisks.map((r) => signals.find((s) => s.id === r.signalId)?.buyerAction).filter((x): x is string => !!x),
    ...unknownSignals.map((s) => s.buyerAction).filter((x): x is string => !!x),
  ])];
  return {
    engineVersion: RISK_ENGINE_VERSION, reraId: i.reraId, asOf: i.asOf, totalScore, band: bandFor(totalScore), coverage, verdict, verdictReasons: reasons,
    categories, dealBreakers, criticalIssues, rankedRisks, positives, missingDocuments,
    financialRisks: knownRisks.filter((s) => s.financial).map((s) => item(s)), legalRisks: knownRisks.filter((s) => s.legal).map((s) => item(s)),
    buyerActions, manualReview: signals.filter((s) => s.manualReview).map((s) => item(s)),
  };
}

const catW = (k: CategoryKey) => CATEGORIES.find((c) => c.key === k)!.weight;

/** Public view: bands, coverage and cited findings per category; no verdict or buy/don't-buy wording. */
export function publicRiskView(r: RiskReport) {
  return {
    band: r.band, score: r.totalScore, coverage: r.coverage, asOf: r.asOf,
    categories: r.categories.map((c) => ({
      key: c.key, label: c.label, weight: c.weight, score: c.score, band: c.band, coverage: c.coverage,
      findings: c.signals.filter((s) => s.known && !s.manualReview).map((s) => ({ label: s.label, detail: s.detail, citations: s.citations.filter((x) => x.kind !== "db") })),
    })),
  };
}

/* ------------------------------------------------------------------ hashing */

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  return `{${Object.keys(v as object).sort().filter((k) => (v as Record<string, unknown>)[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify((v as Record<string, unknown>)[k])}`).join(",")}}`;
}

/**
 * Hash of everything that can change the result. asOf is replaced by the one thing it decides (has the completion
 * deadline passed?), so re-running daily stores a new version only when the outcome inputs actually change.
 */
export function inputsHash(i: RiskInputs): string {
  const C = i.construction;
  const deadline = C.revisedApplicable === false ? C.originalCompletion : C.revisedCompletion ?? C.originalCompletion;
  const { asOf: _asOf, ...rest } = i;
  void _asOf;
  return createHash("sha256").update(stableStringify({ engine: RISK_ENGINE_VERSION, ...rest, deadlinePassed: deadline ? deadline < i.asOf : null })).digest("hex");
}

/** Inputs with nothing known (every signal unknown). Useful as a base for tests and for registrations with no data. */
export function emptyInputs(reraId: string, asOf: string): RiskInputs {
  return {
    reraId, asOf,
    registration: { status: null, pageStatus: null, extensionCount: null, extensionInferred: false },
    land: { landownerTypes: null, thirdPartyLandowner: null, titleReportPresent: null, ctsPresent: null, conveyanceDone: null, ownershipConflicts: null, promoterChange: null },
    legal: { litigationDeclared: null, litigationCases: null, openLitigationCases: null, complaintsAgainst: null, complaintsAgainstOpen: null, complaintsByPromoter: null, complaintsAmbiguous: null, appealsAgainst: null, regulatoryActions: null, legalRecords: null, unresolvedConflicts: null },
    promoter: { insolvencyScreened: false, openCharges: null, otherProjectsTotal: null, otherProjectsLapsed: null },
    approvals: { ccRows: null, ccWithDetails: null, layoutApproval: null, buildingPlanApproval: null },
    construction: { originalCompletion: null, revisedCompletion: null, revisedApplicable: null, completed: null },
    encumbrance: { declared: null, detailState: null, rows: null, notInCersai: null, promoterChargesOpen: null },
    buildings: { buildingRows: null, unitRows: null, unitsTotal: null, parkingRows: null, parkingTotal: null, hiddenRows: 0, unitTotalsConsistent: null },
    location: { status: null, sharedCoordinate: false, crz: null, flood: null },
    findings: [], citations: {},
  };
}
