/**
 * Agent Q: completeness score + validation rules for every project, batched, stored in project_quality.
 * Also resolves open conflict_log rows with the MahaRERA-wins rule (Phase 6 step 2).
 *
 *   npm run quality:score                       all RERA registrations, batches of 500
 *   npm run quality:score -- --batch 1000
 *   npm run quality:score -- --rera P51800046272 [--rera …]
 *   npm run quality:score -- --dry-run          compute and print, write nothing
 *   npm run quality:score -- --no-reconcile     leave conflict_log untouched
 */
import { pool } from "../src/lib/db";
import { evaluateBatch, saveQuality, type QueryFn } from "../src/lib/quality/load";
import { reconcileConflicts } from "../src/lib/quality/reconcile";

const q: QueryFn = async <T,>(sql: string, params: unknown[] = []) => (await pool().query(sql, params))[0] as T[];

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((a, i) => { if (a === name && process.argv[i + 1]) out.push(process.argv[i + 1]); });
  return out;
}

async function main() {
  const batch = Math.max(50, Math.min(2000, Number(args("--batch")[0] ?? 500)));
  const dryRun = process.argv.includes("--dry-run");
  const only = args("--rera").map((s) => s.trim().toUpperCase());
  const ids = only.length
    ? only
    : (await q<{ rera_id: string }>("SELECT rera_id FROM rera_registrations ORDER BY rera_id")).map((r) => r.rera_id);

  const t0 = Date.now();
  const dist = new Array(10).fill(0) as number[];
  const issues = new Map<string, number>();
  let done = 0;
  let sum = 0;
  for (let i = 0; i < ids.length; i += batch) {
    const part = ids.slice(i, i + batch);
    const results = await evaluateBatch(q, part);
    if (!dryRun) await saveQuality(q, results);
    for (const r of results) {
      dist[Math.min(9, Math.floor(r.score / 10))]++;
      sum += r.score;
      for (const x of r.issues) issues.set(`${x.rule}:${x.severity}`, (issues.get(`${x.rule}:${x.severity}`) ?? 0) + 1);
      if (only.length) console.log(JSON.stringify({ rera: r.reraId, score: r.score, components: r.components.map((c) => `${c.key} ${c.earned}/${c.weight}`), issues: r.issues }, null, 1));
    }
    done += results.length;
    process.stdout.write(`batch ${Math.floor(i / batch) + 1}: ${done}/${ids.length} scored (${((Date.now() - t0) / 1000).toFixed(1)} s)\n`);
  }
  const rec = process.argv.includes("--no-reconcile") ? null : await reconcileConflicts(q, { dryRun });
  console.log(JSON.stringify({
    scored: done, written: !dryRun, seconds: Math.round((Date.now() - t0) / 100) / 10,
    mean: done ? Math.round((sum / done) * 10) / 10 : null,
    distribution: Object.fromEntries(dist.map((n, i) => [i === 9 ? "90-100" : `${i * 10}-${i * 10 + 9}`, n])),
    issues: Object.fromEntries([...issues.entries()].sort((a, b) => b[1] - a[1])),
    conflicts: rec,
  }, null, 2));
  await pool().end();
}

main().catch(async (e) => {
  console.error(e);
  await pool().end().catch(() => {});
  process.exit(1);
});
