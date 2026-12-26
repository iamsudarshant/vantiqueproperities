import "server-only";
/**
 * Entry and exit conditions per phase (spec → PHASES), evaluated against the database.
 * A phase may run only when every phase in `requires` has met its exit criteria (override: --force-entry,
 * which is recorded in the batch checkpoint).
 */
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { phaseDef } from "./phases";

export type Criterion = { label: string; value: string; target: string; met: boolean };
export type ExitResult = { phase: number; planned: boolean; met: boolean; criteria: Criterion[] };

/** Core MahaRERA fields checked for the pilot fill rate (registry snapshot + project page + nested views). */
export const CORE_FIELDS = {
  registry: ["registered_name", "promoter_name_raw", "status", "project_type", "registration_date", "original_completion", "proposed_completion", "total_units", "pincode"],
  details: ["land_area_sqm", "sanctioned_builtup_sqm", "cts_survey_no", "latitude", "longitude", "litigation_declared", "has_financial_encumbrance", "planning_authority"],
  child: ["rera_buildings", "rera_unit_types", "rera_parking"],
} as const;

export type FillRate = { projects: number; rate: number | null; byField: Record<string, number> };

/** Share of core fields that are non-null over the given projects (0–1), and per field. */
export async function coreFillRate(reraIds: readonly string[]): Promise<FillRate> {
  if (!reraIds.length) return { projects: 0, rate: null, byField: {} };
  const reg = CORE_FIELDS.registry.map((c) => `SUM(r.\`${c}\` IS NOT NULL) AS \`${c}\``).join(", ");
  const det = CORE_FIELDS.details.map((c) => `SUM(d.\`${c}\` IS NOT NULL) AS \`${c}\``).join(", ");
  const child = CORE_FIELDS.child.map((t) => `SUM(EXISTS (SELECT 1 FROM \`${t}\` x WHERE x.rera_id = r.rera_id)) AS \`${t}\``).join(", ");
  const [[row]] = await pool().query<RowDataPacket[]>(
    `SELECT COUNT(*) AS n, ${reg}, ${det}, ${child}
     FROM rera_registrations r LEFT JOIN rera_project_details d ON d.rera_id = r.rera_id WHERE r.rera_id IN (?)`,
    [reraIds],
  );
  const n = Number(row.n);
  const byField: Record<string, number> = {};
  let sum = 0;
  let cnt = 0;
  for (const f of [...CORE_FIELDS.registry, ...CORE_FIELDS.details, ...CORE_FIELDS.child]) {
    const v = n ? Number(row[f] ?? 0) / n : 0;
    byField[f] = Math.round(v * 1000) / 1000;
    sum += v;
    cnt++;
  }
  return { projects: n, rate: n ? Math.round((sum / cnt) * 1000) / 1000 : null, byField };
}

type Counts = { agent: string; source: string; status: string; error_code: string | null; n: number };

async function jobCounts(phase: number): Promise<Counts[]> {
  const [rows] = await pool().query<RowDataPacket[]>(
    "SELECT agent, source, status, error_code, COUNT(*) AS n FROM pipeline_jobs WHERE phase = ? GROUP BY agent, source, status, error_code",
    [phase],
  );
  return rows.map((r) => ({ agent: r.agent, source: r.source, status: r.status, error_code: r.error_code, n: Number(r.n) }));
}

const sum = (rows: Counts[], f: (r: Counts) => boolean) => rows.filter(f).reduce((s, r) => s + r.n, 0);
const ratio = (a: number, b: number) => (b ? a / b : null);
const fmt = (v: number | null) => (v == null ? "n/a" : `${Math.round(v * 1000) / 10}%`);

function rateCriterion(label: string, rows: Counts[], agents: string[], ok: (s: string) => boolean, target: number): Criterion {
  const mine = rows.filter((r) => agents.includes(r.agent));
  const total = sum(mine, () => true);
  const v = ratio(sum(mine, (r) => ok(r.status)), total);
  return { label, value: total ? `${fmt(v)} of ${total}` : "no tasks", target: `≥ ${fmt(target)}`, met: v != null && v >= target - 1e-9 };
}

const isDone = (s: string) => s === "done" || s === "partial";

export async function evaluateExit(phase: number): Promise<ExitResult> {
  phaseDef(phase);
  const rows = await jobCounts(phase);
  const planned = rows.length > 0;
  const criteria: Criterion[] = [];
  const open = sum(rows, (r) => r.status === "running" || (r.status === "queued" && r.error_code !== "no_agent_registered"));
  switch (phase) {
    case 0: {
      const [ids] = await pool().query<RowDataPacket[]>("SELECT DISTINCT entity_id FROM pipeline_jobs WHERE phase = 0 AND entity_type = 'rera'");
      const fill = await coreFillRate(ids.map((r) => r.entity_id as string));
      criteria.push({ label: "Core MahaRERA field fill rate (pilot projects)", value: `${fmt(fill.rate)} over ${fill.projects}`, target: "≥ 95%", met: (fill.rate ?? 0) >= 0.95 });
      const [[u]] = await pool().query<RowDataPacket[]>(
        `SELECT COALESCE(SUM(CAST(JSON_VALUE(stats_json, '$.final.unhandled_exceptions') AS DECIMAL(20,0))), 0) AS n FROM pipeline_batches WHERE phase = 0`,
      );
      const unhandled = Number(u.n) + sum(rows, (r) => r.error_code === "unhandled_exception");
      criteria.push({ label: "Unhandled exceptions", value: String(unhandled), target: "0", met: unhandled === 0 });
      break;
    }
    case 1: {
      criteria.push(rateCriterion("Projects done (Agent A)", rows, ["A"], (s) => s === "done", 0.98));
      const noCode = sum(rows, (r) => r.status === "failed" && !r.error_code);
      criteria.push({ label: "Failures without an error_code", value: String(noCode), target: "0", met: noCode === 0 });
      break;
    }
    case 2:
      criteria.push(rateCriterion("Projects mapped to a promoter (Agent C)", rows, ["C"], isDone, 1));
      criteria.push(rateCriterion("Documents parsed (Agent B)", rows, ["B"], isDone, 0.9));
      break;
    case 3:
      criteria.push(rateCriterion("CIN/LLPIN resolved (Agent D)", rows, ["D"], (s) => s === "done", 0.9));
      break;
    case 4:
      criteria.push(rateCriterion("Promoters screened or queued (Agent E)", rows, ["E"], (s) => s !== "failed" && s !== "queued" && s !== "running", 1));
      break;
    case 5:
      criteria.push(rateCriterion("Portal listings (Agent F)", rows, ["F"], isDone, 0.6));
      criteria.push(rateCriterion("Media and logos (Agent G)", rows, ["G"], isDone, 0.5));
      criteria.push(rateCriterion("Location context (Agent H)", rows, ["H"], isDone, 0.95));
      break;
    case 6: {
      criteria.push(rateCriterion("QA tasks done (Agent Q)", rows, ["Q"], (s) => s === "done", 1));
      const [[q]] = await pool().query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n, SUM(completeness_score < 60 AND (issues_json IS NULL OR issues_json = '[]')) AS low
         FROM project_quality WHERE rera_id IN (SELECT entity_id FROM pipeline_jobs WHERE phase = 6 AND entity_type = 'rera')`,
      );
      criteria.push({ label: "Projects below 60 without a documented reason", value: String(Number(q.low ?? 0)), target: "0", met: Number(q.n) > 0 && Number(q.low ?? 0) === 0 });
      break;
    }
  }
  criteria.push({ label: "Open tasks (queued or running, excluding those awaiting an adapter)", value: String(open), target: "0", met: open === 0 });
  return { phase, planned, met: planned && criteria.every((c) => c.met), criteria };
}

export async function evaluateEntry(phase: number): Promise<{ met: boolean; requires: ExitResult[] }> {
  const def = phaseDef(phase);
  const requires = await Promise.all(def.requires.map((p) => evaluateExit(p)));
  return { met: requires.every((r) => r.met), requires };
}
