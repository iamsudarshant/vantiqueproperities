/**
 * Health checks: DB, app pages + public APIs, external map services, Overpass mirrors, data freshness, backups,
 * disk and logs. Writes data/monitor/health-<stamp>.json, latest.json, latest.md and a monitor_runs row.
 * See docs/MONITORING.md. Thresholds: src/lib/monitor/config.ts.
 *
 *   npm run monitor:health
 *   npm run monitor:health -- --base-url=http://localhost:3000 --trigger=scheduled
 *
 * Exit code: 0 ok, 1 warn, 2 fail (so a scheduler can flag it), 3 crashed.
 */
import { pool } from "../src/lib/db";
import { runMonitor, type QueryFn } from "../src/lib/monitor/checks";
import { sanitizeError } from "../src/lib/monitor/evaluate";
import { persistReport, STATUS_TEXT } from "../src/lib/monitor/persist";

const arg = (name: string) => process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
const q: QueryFn = async <T,>(sql: string, params: unknown[] = []) => (await pool().query(sql, params))[0] as T[];

async function main() {
  const baseUrl = arg("base-url") ?? process.argv.slice(2).find((a) => /^https?:\/\//.test(a));
  const report = await runMonitor({ q, baseUrl, trigger: arg("trigger") ?? "cli" });
  const saved = await persistReport(report, q);
  for (const c of report.checks) console.log(`${STATUS_TEXT[c.status].padEnd(4)}  ${c.group} / ${c.label}: ${c.value}`);
  console.log(JSON.stringify({
    overall: report.overall, counts: report.counts, durationMs: report.durationMs,
    overpassUp: report.metrics.overpassUp, pins: report.metrics.pinsCount, qualityMean: report.metrics.qualityMean,
    runId: saved.id, report: saved.mdFile,
  }, null, 2));
  process.exitCode = report.overall === "ok" ? 0 : report.overall === "warn" ? 1 : 2;
}

main()
  .catch((e) => {
    console.error(sanitizeError(e instanceof Error ? e.message : String(e), process.env.DATABASE_URL));
    process.exitCode = 3;
  })
  .finally(() => pool().end().catch(() => {}));
