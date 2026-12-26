import "server-only";
/**
 * Exports: the manual-review queue (CSV), the progress summary and pilot_report.md
 * (written to data/pipeline/reports/). Every figure is read from the database at export time.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { CORE_FIELDS, coreFillRate, evaluateExit, type ExitResult } from "./exit";
import { reportsDir, toCsv } from "./paths";
import { PHASES } from "./phases";
import { REFERENCE_RERA_ID } from "./planner";
import { formatDuration, pct, type BatchStats } from "./stats";
import { pendingStop } from "./orchestrator";

/* ---------------------------------------------------------------- manual-review queue */

export const MANUAL_QUEUE_HEADER = [
  "kind", "id", "phase", "agent", "source", "source_access", "entity_type", "entity_id", "name", "status", "error_code", "reason",
  "field", "value_a", "source_a", "value_b", "source_b", "created_at_utc", "how_to_resolve",
] as const;

const HOW: Record<string, string> = {
  manual_queue: "Capture from the official source by hand (for MahaRERA: /admin/rera/{rera_no}), or obtain an official/licensed data release.",
  blocked_captcha: "CAPTCHA-gated: look up manually or via a licensed provider. Never bypass the CAPTCHA.",
  blocked_auth: "Login-gated: look up manually or via a licensed provider.",
  conflict: "Compare both values against the official source and resolve the conflict_log row (MahaRERA wins on regulated fields).",
};

export type ManualQueueRow = (string | number | null)[];

export async function manualQueueRows(opts: { limit?: number; source?: string } = {}): Promise<ManualQueueRow[]> {
  const lim = opts.limit ?? 1_000_000;
  const [jobs] = await pool().query<RowDataPacket[]>(
    `SELECT j.id, j.phase, j.agent, j.source, s.access, j.entity_type, j.entity_id, j.status, j.error_code, j.result_json, j.created_at,
            COALESCE(r.registered_name, d.legal_name) AS name
     FROM pipeline_jobs j
     LEFT JOIN source_registry s ON s.code = j.source
     LEFT JOIN rera_registrations r ON j.entity_type = 'rera' AND r.rera_id = j.entity_id
     LEFT JOIN developers d ON j.entity_type = 'promoter' AND CAST(d.id AS CHAR) = j.entity_id
     WHERE j.status IN ('manual_queue','blocked_captcha','blocked_auth') ${opts.source ? "AND j.source = ?" : ""}
     ORDER BY j.phase, j.source, j.id LIMIT ?`,
    opts.source ? [opts.source, lim] : [lim],
  );
  const out: ManualQueueRow[] = jobs.map((j) => {
    let reason: string | null = null;
    try {
      const r = JSON.parse(j.result_json ?? "null") as { meta?: { gate?: string }; handoff?: { notes?: string } } | null;
      reason = r?.meta?.gate ?? r?.handoff?.notes ?? null;
    } catch {
      reason = null;
    }
    return [
      "job", Number(j.id), Number(j.phase), j.agent, j.source, j.access, j.entity_type, j.entity_id, j.name ?? null, j.status, j.error_code, reason,
      null, null, null, null, null, j.created_at, (HOW[j.status] ?? "").replace("{rera_no}", j.entity_type === "rera" ? j.entity_id : "{rera_no}"),
    ];
  });
  if (!opts.source) {
    const [conf] = await pool().query<RowDataPacket[]>(
      `SELECT id, entity, entity_id, field, value_a, source_a, value_b, source_b, resolution, created_at FROM conflict_log
       WHERE resolution IS NULL OR resolution = 'manual' ORDER BY id LIMIT ?`,
      [lim],
    );
    for (const c of conf) {
      out.push([
        "conflict", Number(c.id), null, null, c.source_b, null, c.entity, c.entity_id, null, c.resolution ?? "open", null, null,
        c.field, c.value_a, c.source_a, c.value_b, c.source_b, c.created_at, HOW.conflict,
      ]);
    }
  }
  return out;
}

export async function manualQueueCsv(): Promise<string> {
  return toCsv(MANUAL_QUEUE_HEADER, await manualQueueRows());
}

async function writeReport(name: string, body: string): Promise<string> {
  const dir = reportsDir();
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, body);
  return file;
}

export async function writeManualQueueCsv(): Promise<string> {
  return writeReport("manual_review_queue.csv", await manualQueueCsv());
}

/* ---------------------------------------------------------------- shared queries */

type SourceRow = { source: string; access: string; agent: string; status: string; n: number; avg_ms: number | null; dispatched: number };

async function jobsBySource(phase: number): Promise<SourceRow[]> {
  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT j.source, COALESCE(s.access, '?') AS access, j.agent, j.status, COUNT(*) AS n,
            AVG(CAST(JSON_VALUE(j.result_json, '$.meta.duration_ms') AS DECIMAL(12,1))) AS avg_ms,
            SUM(JSON_VALUE(j.result_json, '$.meta.dispatched') = 'true') AS dispatched
     FROM pipeline_jobs j LEFT JOIN source_registry s ON s.code = j.source
     WHERE j.phase = ? GROUP BY j.source, s.access, j.agent, j.status ORDER BY j.agent, j.source, j.status`,
    [phase],
  );
  return rows.map((r) => ({
    source: r.source, access: r.access, agent: r.agent, status: r.status, n: Number(r.n),
    avg_ms: r.avg_ms == null ? null : Number(r.avg_ms), dispatched: Number(r.dispatched ?? 0),
  }));
}

function sourceTable(rows: SourceRow[]): { lines: string[]; perSource: Map<string, { agent: string; access: string; total: number; byStatus: Record<string, number>; dispatched: number; failed: number; avgMs: number | null }> } {
  const per = new Map<string, { agent: string; access: string; total: number; byStatus: Record<string, number>; dispatched: number; failed: number; avgMs: number | null; msSum: number; msN: number }>();
  for (const r of rows) {
    const p = per.get(r.source) ?? { agent: r.agent, access: r.access, total: 0, byStatus: {}, dispatched: 0, failed: 0, avgMs: null, msSum: 0, msN: 0 };
    p.total += r.n;
    p.byStatus[r.status] = (p.byStatus[r.status] ?? 0) + r.n;
    p.dispatched += r.dispatched;
    if (r.status === "failed") p.failed += r.n;
    if (r.avg_ms != null && r.dispatched) {
      p.msSum += r.avg_ms * r.dispatched;
      p.msN += r.dispatched;
    }
    per.set(r.source, p);
  }
  const statuses = ["done", "partial", "not_found", "failed", "blocked_captcha", "blocked_auth", "manual_queue", "skipped_policy", "queued", "running"];
  const lines = [
    `| Agent | Source | Access | Tasks | ${statuses.join(" | ")} | Dispatched | Failure rate | Avg s/task |`,
    `|---|---|---|---:|${statuses.map(() => "---:").join("|")}|---:|---:|---:|`,
  ];
  for (const [src, p] of per) {
    p.avgMs = p.msN ? p.msSum / p.msN : null;
    lines.push(
      `| ${p.agent} | ${src} | ${p.access} | ${p.total} | ${statuses.map((s) => p.byStatus[s] ?? 0).join(" | ")} | ${p.dispatched} | ${p.dispatched ? pct(p.failed / p.dispatched) : "n/a"} | ${p.avgMs == null ? "n/a" : (p.avgMs / 1000).toFixed(2)} |`,
    );
  }
  return { lines, perSource: per };
}

function exitLines(e: ExitResult): string[] {
  return [
    `| Criterion | Value | Target | Met |`,
    `|---|---|---|---|`,
    ...e.criteria.map((c) => `| ${c.label} | ${c.value} | ${c.target} | ${c.met ? "yes" : "**no**"} |`),
  ];
}

/* ---------------------------------------------------------------- progress summary */

export async function progressSummary(): Promise<{ markdown: string; json: unknown }> {
  const [byPhase] = await pool().query<RowDataPacket[]>("SELECT phase, status, COUNT(*) AS n FROM pipeline_jobs GROUP BY phase, status ORDER BY phase, status");
  const [batches] = await pool().query<RowDataPacket[]>("SELECT phase, status, COUNT(*) AS n FROM pipeline_batches GROUP BY phase, status");
  const stop = await pendingStop();
  const lines = [`# Pipeline progress summary`, ``, `Generated ${new Date().toISOString()} (UTC).`, ``];
  lines.push(stop ? `**Stop rule triggered** at phase ${stop.phase} batch ${stop.batchNo}: ${stop.reasons.join("; ")}. Waiting for a human decision.` : "Stop rule: not triggered.", "");
  const json: Record<string, unknown> = { generated_at: new Date().toISOString(), stop, phases: {} };
  for (const p of PHASES) {
    const jobs = byPhase.filter((r) => Number(r.phase) === p.phase);
    if (!jobs.length) continue;
    const exit = await evaluateExit(p.phase);
    const b = batches.filter((r) => Number(r.phase) === p.phase).map((r) => `${r.status} ${r.n}`).join(", ");
    lines.push(`## Phase ${p.phase}: ${p.name}`, "", `Batches: ${b || "none"}. Jobs: ${jobs.map((j) => `${j.status} ${j.n}`).join(", ")}.`, "");
    lines.push(...sourceTable(await jobsBySource(p.phase)).lines, "", `Exit criteria (${p.exitSummary}):`, "", ...exitLines(exit), "");
    (json.phases as Record<string, unknown>)[p.phase] = { jobs: Object.fromEntries(jobs.map((j) => [j.status, Number(j.n)])), exit };
  }
  return { markdown: lines.join("\n"), json };
}

export async function writeProgressSummary(): Promise<string[]> {
  const s = await progressSummary();
  return [await writeReport("progress_summary.md", s.markdown), await writeReport("progress_summary.json", JSON.stringify(s.json, null, 2))];
}

/* ---------------------------------------------------------------- pilot report */

/** The spec's reference values for P51800046272 and where each one lives in our schema. */
const REFERENCE_CHECKS: { label: string; expected: string; sql: string }[] = [
  { label: "Promoter", expected: "SUSHANKU REALTY PRIVATE LIMITED", sql: "SELECT promoter_name_raw AS v FROM rera_registrations WHERE rera_id = ?" },
  { label: "Land area (sqm)", expected: "1487.32", sql: "SELECT land_area_sqm AS v FROM rera_project_details WHERE rera_id = ?" },
  { label: "Sanctioned built-up (sqm)", expected: "12669.55", sql: "SELECT sanctioned_builtup_sqm AS v FROM rera_project_details WHERE rera_id = ?" },
  { label: "CTS", expected: "268A/1", sql: "SELECT cts_survey_no AS v FROM rera_project_details WHERE rera_id = ?" },
  { label: "Original completion", expected: "2025-12-31", sql: "SELECT original_completion AS v FROM rera_registrations WHERE rera_id = ?" },
  { label: "Revised completion", expected: "2026-11-30", sql: "SELECT proposed_completion AS v FROM rera_registrations WHERE rera_id = ?" },
  { label: "Buildings", expected: "1", sql: "SELECT NULLIF(COUNT(*), 0) AS v FROM rera_buildings WHERE rera_id = ?" },
  { label: "Sanctioned / habitable floors", expected: "23 / 22", sql: "SELECT CONCAT(MAX(sanctioned_floors), ' / ', MAX(habitable_floors)) AS v FROM rera_buildings WHERE rera_id = ?" },
  { label: "Units (residential + non-residential = total)", expected: "273 + 4 = 277", sql: "SELECT CONCAT(SUM(residential_units), ' + ', SUM(non_residential_units), ' = ', SUM(total_units)) AS v FROM rera_buildings WHERE rera_id = ?" },
  { label: "Total units (registry)", expected: "277", sql: "SELECT total_units AS v FROM rera_registrations WHERE rera_id = ?" },
  { label: "Parking (four-wheeler / total)", expected: "51 / 204", sql: "SELECT CONCAT(SUM(four_wheeler), ' / ', SUM(total)) AS v FROM rera_parking WHERE rera_id = ?" },
  { label: "Litigation declared", expected: "0 (No)", sql: "SELECT litigation_declared AS v FROM rera_project_details WHERE rera_id = ?" },
  { label: "Financial encumbrance", expected: "1 (Yes)", sql: "SELECT has_financial_encumbrance AS v FROM rera_project_details WHERE rera_id = ?" },
  { label: "Lat / long", expected: "19.1602527, 72.8400458", sql: "SELECT CONCAT(latitude, ', ', longitude) AS v FROM rera_project_details WHERE rera_id = ?" },
];

function norm(s: string) {
  return s.replace(/\s+/g, " ").replace(/\b(\d+)\.(\d*?)0+\b/g, (_, a, b) => (b ? `${a}.${b}` : a)).replace(/ \(.*\)$/, "").trim().toLowerCase();
}

export async function pilotReport(): Promise<string> {
  const [[meta]] = await pool().query<RowDataPacket[]>(
    "SELECT current_database() AS db, (SELECT COUNT(*) FROM rera_registrations) AS registry, (SELECT COUNT(DISTINCT entity_id) FROM pipeline_jobs WHERE phase = 0 AND entity_type = 'rera') AS projects, (SELECT COUNT(DISTINCT entity_id) FROM pipeline_jobs WHERE phase = 0 AND entity_type = 'promoter') AS promoters",
  );
  const [batches] = await pool().query<RowDataPacket[]>("SELECT id, batch_no, status, stats_json, started_at, finished_at FROM pipeline_batches WHERE phase = 0 ORDER BY batch_no");
  const [sample] = await pool().query<RowDataPacket[]>(
    `SELECT r.rera_id, r.registered_name, r.status, r.project_type, r.total_units FROM rera_registrations r
     WHERE r.rera_id IN (SELECT entity_id FROM pipeline_jobs WHERE phase = 0 AND entity_type = 'rera') ORDER BY r.rera_id`,
  );
  const categories = new Map<string, string>();
  const adapters = new Set<string>();
  let unhandled = 0;
  let wall: number | null = null;
  for (const b of batches) {
    const s = JSON.parse(b.stats_json ?? "{}") as {
      plan?: { pilot_sample?: { rera_id: string; category: string }[] };
      final?: BatchStats; events?: { unhandled_exceptions?: number }; run?: { adapters?: string[] };
    };
    for (const x of s.plan?.pilot_sample ?? []) categories.set(x.rera_id, x.category);
    for (const a of s.run?.adapters ?? []) adapters.add(a);
    unhandled += s.events?.unhandled_exceptions ?? 0;
    if (b.started_at && b.finished_at) wall = (wall ?? 0) + (Date.parse(`${b.finished_at.replace(" ", "T")}Z`) - Date.parse(`${b.started_at.replace(" ", "T")}Z`)) / 1000;
  }
  const ids = sample.map((r) => r.rera_id as string);
  const fill = await coreFillRate(ids);
  const exit = await evaluateExit(0);
  const src = sourceTable(await jobsBySource(0));
  const count = (k: string) => {
    const m = new Map<string, number>();
    for (const r of sample) m.set(String(r[k] ?? "unknown"), (m.get(String(r[k] ?? "unknown")) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([a, n]) => `${a} ${n}`).join(", ");
  };
  const catCount = new Map<string, number>();
  for (const c of categories.values()) catCount.set(c, (catCount.get(c) ?? 0) + 1);

  const ref: string[] = ["| Field | Spec value | Stored value | Match |", "|---|---|---|---|"];
  let refMatch = 0;
  for (const c of REFERENCE_CHECKS) {
    let v: string | null = null;
    try {
      const [rows] = await pool().query<RowDataPacket[]>(c.sql, [REFERENCE_RERA_ID]);
      v = rows[0]?.v == null ? null : String(rows[0].v);
    } catch (e) {
      v = `error: ${e instanceof Error ? e.message : String(e)}`;
    }
    const ok = v != null && norm(v) === norm(c.expected);
    if (ok) refMatch++;
    ref.push(`| ${c.label} | ${c.expected} | ${v ?? "_not captured_"} | ${ok ? "yes" : "no"} |`);
  }

  // Throughput and the 50k estimate.
  const perSourceRows = [...src.perSource.entries()];
  const ran = perSourceRows.filter(([, p]) => p.dispatched > 0 && p.avgMs != null);
  const projects = Number(meta.projects) || 1;
  const manualPerProject = perSourceRows.reduce((s, [, p]) => s + (p.byStatus.manual_queue ?? 0) + (p.byStatus.blocked_captcha ?? 0) + (p.byStatus.blocked_auth ?? 0), 0) / projects;
  const autoSecPerProject = ran.reduce((s, [, p]) => s + (p.avgMs! / 1000) * (p.dispatched / projects), 0);
  const est = ran.length ? formatDuration((autoSecPerProject * 50_000) / Math.max(1, Math.min(4, ran.length))) : null;
  const polite = (req: number) => formatDuration(50_000 * req * 2.5);

  const lines = [
    `# Pilot report — Phase 0 (setup and pilot)`,
    ``,
    `Generated ${new Date().toISOString()} (UTC) from database \`${meta.db}\` (${Number(meta.registry).toLocaleString("en-IN")} registrations in the registry).`,
    `All figures below are read from \`pipeline_jobs\`, \`pipeline_batches\`, \`rera_registrations\` and \`rera_project_details\` at export time.`,
    ``,
    `## Verdict`,
    ``,
    exit.met
      ? `**Exit criteria met.** Phase 1 may start.`
      : `**Exit criteria NOT met.** Phase 1 must not start (the orchestrator refuses it without \`--force-entry\`).`,
    ``,
    ...exitLines(exit),
    ``,
    `## Sample`,
    ``,
    `${sample.length} projects (${Number(meta.promoters)} distinct promoters), including the reference project ${REFERENCE_RERA_ID}.`,
    ``,
    `- By pilot category: ${[...catCount.entries()].map(([k, v]) => `${k} ${v}`).join(", ") || "n/a"}`,
    `- By registry status: ${count("status")}`,
    `- By project type: ${count("project_type")}`,
    ``,
    `Note: "multi-building" cannot be selected from the registry (building counts come from the MahaRERA page), so projects with ≥ 500 units stand in for it.`,
    ``,
    `## Adapters available during the run`,
    ``,
    adapters.size ? [...adapters].map((a) => `- ${a}`).join("\n") : `- None were registered with the orchestrator. Every task was decided by \`source_registry.access\` (manual queue, blocked, policy-skipped) or is held until an adapter is registered.`,
    ``,
    `## Tasks by source`,
    ``,
    ...src.lines,
    ``,
    `Unhandled exceptions recorded: ${unhandled}. Batch wall-clock time: ${wall == null ? "n/a" : formatDuration(wall)}.`,
    ``,
    `## Throughput`,
    ``,
    ran.length
      ? `Seconds per project per source (dispatched tasks only): ${ran.map(([s, p]) => `${s} ${(p.avgMs! / 1000).toFixed(2)} s`).join(", ")}.`
      : `No task was dispatched to an adapter, so there is no measured seconds-per-project figure yet.`,
    ``,
    `## Core MahaRERA field fill rate`,
    ``,
    `Overall ${pct(fill.rate)} over ${fill.projects} projects (${CORE_FIELDS.registry.length + CORE_FIELDS.details.length + CORE_FIELDS.child.length} core fields: registry snapshot, project-page details, and building / unit-type / parking rows). Target ≥ 95%.`,
    ``,
    `| Field | Fill rate |`,
    `|---|---:|`,
    ...Object.entries(fill.byField).map(([f, v]) => `| ${f} | ${pct(v)} |`),
    ``,
    `The registry fields come from the AskRera snapshot (already imported). The project-page fields need Agent A; the MahaRERA portal is \`manual_only\` in \`source_registry\` (no public API, robots.txt 403, CAPTCHA), so they fill only through manual capture or an official data release.`,
    ``,
    `## Reference check: ${REFERENCE_RERA_ID}`,
    ``,
    `${refMatch} of ${REFERENCE_CHECKS.length} reference values are stored and match the spec.`,
    ``,
    ...ref,
    ``,
    `## Estimated time to finish 50,000 projects`,
    ``,
    est ? `- Automated sources that ran: about ${est} at the measured rate (≤ 4 workers per domain).` : `- Automated adapters: not measurable yet (none ran).`,
    `- Politeness floor per domain (one request every 2–3 s, mean 2.5 s): ${polite(1)} at 1 request per project; ${polite(8)} at 8 requests per project (a MahaRERA summary page plus 7 nested views), if MahaRERA were automatable. It is not (manual_only).`,
    `- Manual-review load: ${manualPerProject.toFixed(1)} manual / blocked task(s) per project in the pilot, i.e. about ${Math.round(manualPerProject * 50_000).toLocaleString("en-IN")} manual tasks at 50,000 projects unless an official or licensed data release replaces them.`,
    ``,
    `## Decisions needed`,
    ``,
    `1. MahaRERA project pages (Agent A, Phase 1 gate): obtain an official bulk release / API, or staff manual capture. Without it the 95% core fill target cannot be met and Phase 1 cannot start.`,
    `2. Licensed providers for MCA (Agent D) and court data (Agent E): set \`PIPELINE_CREDENTIAL_<SOURCE>\` once a contract exists; until then these tasks stay in the manual queue.`,
    `3. Register the adapters being built (see docs/PIPELINE.md); held tasks run automatically on the next pass.`,
    ``,
  ];
  return lines.join("\n");
}

export async function writePilotReport(): Promise<string> {
  return writeReport("pilot_report.md", await pilotReport());
}
