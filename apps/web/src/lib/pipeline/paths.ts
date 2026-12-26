/**
 * Where pipeline files live: <repo>/data (override with PIPELINE_DATA_DIR).
 *   data/raw/{source}/{entity}/{fetched_at}.{ext}   raw evidence (gitignored: data/raw/)
 *   data/pipeline/input_rejects.csv                 invalid input RERA IDs
 *   data/pipeline/reports/                          pilot_report.md, progress summary, manual-review CSV
 */
import { existsSync } from "node:fs";
import path from "node:path";

export function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 5; i++) {
    if (existsSync(path.join(dir, "db", "migrations"))) return dir;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return process.cwd();
}

export function dataDir(): string {
  return process.env.PIPELINE_DATA_DIR ? path.resolve(process.env.PIPELINE_DATA_DIR) : path.join(repoRoot(), "data");
}

export const pipelineDir = () => path.join(dataDir(), "pipeline");
export const reportsDir = () => path.join(pipelineDir(), "reports");
export const rejectsCsvPath = () => path.join(pipelineDir(), "input_rejects.csv");

/** CSV field quoting (RFC 4180); neutralises spreadsheet formulas. */
export function csvCell(v: unknown): string {
  if (v == null) return "";
  let s = typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(header: readonly string[], rows: readonly (readonly unknown[])[]): string {
  return [header.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n") + "\r\n";
}
