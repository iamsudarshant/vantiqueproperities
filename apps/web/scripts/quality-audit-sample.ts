/**
 * Agent Q: draws a random sample (default 1%) of RERA registrations and writes one CSV row per field for manual
 * re-verification against the live MahaRERA page. Auditors fill auditor_verdict (correct / incorrect /
 * missing_on_source / unverifiable), auditor_value and notes; `npm run quality:report` then reports the accuracy.
 * The sample is reproducible from its seed.
 *
 *   npm run quality:audit-sample
 *   npm run quality:audit-sample -- --rate 0.02 --seed 42 --out <dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pool } from "../src/lib/db";
import { AUDIT_HEADER, auditRows, sample, seedFromString, toCsv } from "../src/lib/quality/audit";
import type { QueryFn } from "../src/lib/quality/load";

const q: QueryFn = async <T,>(sql: string, params: unknown[] = []) => (await pool().query(sql, params))[0] as T[];
const ROOT = path.resolve(__dirname, "..", "..", "..");
const arg = (n: string) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : undefined; };

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  const rate = Math.max(0.0001, Math.min(1, Number(arg("--rate") ?? 0.01)));
  const seed = arg("--seed") ? Number(arg("--seed")) : seedFromString(today);
  const out = arg("--out") ? path.resolve(arg("--out")!) : path.join(ROOT, "data", "pipeline", "reports", "audit");
  mkdirSync(out, { recursive: true });
  const ids = (await q<{ rera_id: string }>("SELECT rera_id FROM rera_registrations ORDER BY rera_id")).map((r) => r.rera_id);
  const picked = sample(ids, rate, seed).sort();
  const rows: unknown[][] = [];
  for (let i = 0; i < picked.length; i += 200) rows.push(...(await auditRows(q, picked.slice(i, i + 200))));
  const file = path.join(out, `audit_sample_${today}_seed${seed}.csv`);
  writeFileSync(file, toCsv(AUDIT_HEADER, rows));
  console.log(JSON.stringify({ file, population: ids.length, rate, seed, projects: picked.length, rows: rows.length }, null, 2));
  await pool().end();
}

main().catch(async (e) => {
  console.error(e);
  await pool().end().catch(() => {});
  process.exit(1);
});
