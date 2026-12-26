/**
 * Phase definitions (spec → PHASES). Which agents run in a phase, which entity each source works on,
 * and which earlier phases must have passed their exit criteria first (entry condition).
 * The exit criteria themselves are evaluated against the database in ./exit.ts.
 */
import type { AgentCode, EntityType } from "./agent";

export type PhaseDef = {
  phase: number;
  name: string;
  agents: readonly AgentCode[];
  /** Phases whose exit criteria must be met before this phase may run. */
  requires: readonly number[];
  exitSummary: string;
};

export const PHASES: readonly PhaseDef[] = [
  { phase: 0, name: "Setup and pilot", agents: ["A", "B", "C", "D", "E", "F", "G", "H", "Q"], requires: [],
    exitSummary: "Core MahaRERA field fill rate ≥ 95% on the pilot projects and zero unhandled exceptions." },
  { phase: 1, name: "MahaRERA core extraction", agents: ["A"], requires: [0],
    exitSummary: "≥ 98% of projects done; every failure has an error_code; blocked items queued for manual handling." },
  { phase: 2, name: "Documents and entity resolution", agents: ["B", "C"], requires: [1],
    exitSummary: "Every project maps to a promoter (C done for all); documents parsed for ≥ 90% (B)." },
  { phase: 3, name: "Corporate registry", agents: ["D"], requires: [2],
    exitSummary: "CIN/LLPIN resolved (done) for ≥ 90% of promoter tasks." },
  { phase: 4, name: "Litigation screening", agents: ["E"], requires: [3],
    exitSummary: "Every promoter screened on every forum, or marked blocked / queued for manual review." },
  { phase: 5, name: "Market, media and location", agents: ["F", "G", "H"], requires: [2],
    exitSummary: "Done rate: portals (F) ≥ 60%, media/logo (G) ≥ 50%, location (H) ≥ 95%; every miss is not_found." },
  { phase: 6, name: "QA and reconciliation", agents: ["Q"], requires: [4, 5],
    exitSummary: "All QA tasks done; no project below completeness 60 without a documented reason." },
];

export const PHASE_NUMBERS = PHASES.map((p) => p.phase);

export function phaseDef(phase: number): PhaseDef {
  const p = PHASES.find((x) => x.phase === phase);
  if (!p) throw new Error(`Unknown phase ${phase} (0–6; phase 7 refresh is scheduled separately)`);
  return p;
}

/** Sources searched per promoter (legal entity) rather than per project (spec: work per promoter, not per project). */
const PROMOTER_SOURCES = new Set(["mca", "ecourts", "bombay_hc", "nclt_ibbi", "consumer_commission", "developer_site_logo"]);

/** Default entity a source works on, unless its registered adapter says otherwise. */
export function defaultEntityType(source: string): EntityType {
  return PROMOTER_SOURCES.has(source) ? "promoter" : "rera";
}

/** Spec order for batches: active → extended → completed → lapsed/revoked. */
export const STATUS_PRIORITY_SQL = `CASE r.status
  WHEN 'ongoing' THEN 1 WHEN 'ongoing_extended' THEN 2 WHEN 'completed' THEN 3
  WHEN 'lapsed' THEN 4 WHEN 'deregistered' THEN 4 WHEN 'abeyance' THEN 5 ELSE 6 END`;

export const BATCH_SIZE = 500;
export const MAX_ATTEMPTS = 3;
export const MAX_PARALLEL_PER_DOMAIN = 4;
