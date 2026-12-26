/**
 * Agent Q: writes data/pipeline/reports/quality_report.md (+ below_60.csv) from project_quality, the profile tables,
 * conflict_log, pipeline_jobs and any returned audit CSVs (data/pipeline/reports/audit/*.csv).
 * Run `npm run quality:score` first so project_quality is current.
 *
 *   npm run quality:report
 *   npm run quality:report -- --out <dir>
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pool } from "../src/lib/db";
import { auditResult, toCsv } from "../src/lib/quality/audit";
import type { QueryFn } from "../src/lib/quality/load";
import { gatherReport, renderReport } from "../src/lib/quality/report";

const q: QueryFn = async <T,>(sql: string, params: unknown[] = []) => (await pool().query(sql, params))[0] as T[];
const ROOT = path.resolve(__dirname, "..", "..", "..");

async function main() {
  const i = process.argv.indexOf("--out");
  const out = i >= 0 && process.argv[i + 1] ? path.resolve(process.argv[i + 1]) : path.join(ROOT, "data", "pipeline", "reports");
  mkdirSync(out, { recursive: true });
  const auditDir = path.join(out, "audit");
  const audit = existsSync(auditDir)
    ? readdirSync(auditDir).filter((f) => f.endsWith(".csv")).sort().map((f) => auditResult(f, readFileSync(path.join(auditDir, f), "utf8")))
    : [];
  const data = await gatherReport(q, {
    audit,
    below60Csv: (rows) => writeFileSync(
      path.join(out, "below_60.csv"),
      toCsv(["rera_id", "project_name", "status", "score", "reasons"], rows.map((r) => [r.reraId, r.name, r.status, r.score, r.reasons.join("; ")])),
    ),
  });
  const file = path.join(out, "quality_report.md");
  writeFileSync(file, renderReport(data));
  console.log(JSON.stringify({ file, projects: data.totalProjects, scored: data.scored, mean: data.stats.mean, median: data.stats.median, below60: data.below60Count, distribution: data.distribution }, null, 2));
  await pool().end();
}

main().catch(async (e) => {
  console.error(e);
  await pool().end().catch(() => {});
  process.exit(1);
});
