/**
 * Stores a monitor report: data/monitor/health-<stamp>.json, latest.json, latest.md, and a monitor_runs row.
 */
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Check, MonitorReport, QueryFn } from "./checks";
import { monitorDir, repoRoot } from "./checks";
import { MONITOR_CONFIG } from "./config";
import type { Status } from "./evaluate";

export const STATUS_TEXT: Record<Status, string> = { ok: "OK", warn: "WARN", fail: "FAIL" };

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function renderMarkdown(r: MonitorReport): string {
  const lines = [
    `# Health report — ${STATUS_TEXT[r.overall]}`,
    "",
    `- Run: ${r.startedAt} (${r.trigger}, ${(r.durationMs / 1000).toFixed(1)} s)`,
    `- App base URL: ${r.baseUrl}`,
    `- Database: ${r.database}`,
    `- Checks: ${r.counts.ok} ok, ${r.counts.warn} warn, ${r.counts.fail} fail`,
    `- Overpass mirrors up: ${r.metrics.overpassUp.length ? r.metrics.overpassUp.join(", ") : "none"}`,
    `- Pins: ${r.metrics.pinsCount ?? "?"}; mean quality: ${r.metrics.qualityMean ?? "?"}`,
    "",
  ];
  const groups = [...new Set(r.checks.map((c) => c.group))];
  for (const g of groups) {
    lines.push(`## ${g}`, "", "| Status | Check | Value | Detail |", "|---|---|---|---|");
    for (const c of r.checks.filter((x: Check) => x.group === g)) {
      lines.push(`| ${STATUS_TEXT[c.status]} | ${esc(c.label)} | ${esc(c.value)} | ${esc(c.detail ?? "")} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

const toSqlDate = (iso: string) => iso.replace("T", " ").replace(/\.\d+Z$/, "").replace("Z", "");

/** Writes the report files and inserts a monitor_runs row (returns its id, or null when the DB is down). */
export async function persistReport(r: MonitorReport, q: QueryFn | null, root = repoRoot()): Promise<{ id: number | null; jsonFile: string; mdFile: string }> {
  const dir = monitorDir(root);
  mkdirSync(dir, { recursive: true });
  const stamp = r.startedAt.replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  const json = JSON.stringify(r, null, 2);
  const jsonFile = path.join(dir, `health-${stamp}.json`);
  writeFileSync(jsonFile, json);
  writeFileSync(path.join(dir, "latest.json"), json);
  const mdFile = path.join(dir, "latest.md");
  writeFileSync(mdFile, renderMarkdown(r));
  const reports = readdirSync(dir).filter((f) => /^health-\d{8}-\d{6}\.json$/.test(f)).sort();
  for (const old of reports.slice(0, Math.max(0, reports.length - MONITOR_CONFIG.runs.keepReports))) {
    try {
      unlinkSync(path.join(dir, old));
    } catch {}
  }

  let id: number | null = null;
  if (q && r.metrics.migrationsApplied != null) {
    try {
      const res = (await q(
        `INSERT INTO monitor_runs
           (started_at, finished_at, duration_ms, trigger_source, base_url, overall, ok_count, warn_count, fail_count,
            pins_count, quality_mean, overpass_up, report_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          toSqlDate(r.startedAt), toSqlDate(r.finishedAt), r.durationMs, r.trigger.slice(0, 20), r.baseUrl.slice(0, 200), r.overall,
          r.counts.ok, r.counts.warn, r.counts.fail, r.metrics.pinsCount, r.metrics.qualityMean,
          r.metrics.overpassUp.join(",").slice(0, 300) || null, json,
        ],
      )) as unknown as { insertId?: number };
      id = res && typeof res === "object" && "insertId" in res ? Number(res.insertId) : null;
    } catch (e) {
      console.warn(`monitor_runs insert failed (run npm run db:migrate?): ${e instanceof Error ? e.message : e}`);
    }
  }
  return { id, jsonFile, mdFile };
}
