/**
 * Whole due-diligence pipeline in order: scan → import (+ verification overlay) → consolidate + discrepancies →
 * merge (dry-run unless --apply) → risk (stored only with --apply).
 *   npm run dd:all               dry-run of the L3 merge
 *   npm run dd:all -- --apply    full run
 */
import { consolidate, writeDiscrepancies } from "../src/lib/dd/consolidate";
import { importSessionJsons, importVerification } from "../src/lib/dd/import";
import { scanProjects } from "../src/lib/dd/inventory";
import { formatReport, mergeProject } from "../src/lib/dd/merge";
import { computeAndStoreRisk } from "../src/lib/dd/risk-store";
import { flag, run } from "./dd-args";

run(async () => {
  const apply = flag("apply");
  const stages = 5;
  const step = (i: number, s: string) => console.log(`[dd:all] ${Math.round((i / stages) * 100)}% ${s}`);
  step(0, "scan");
  console.log(JSON.stringify(await scanProjects()));
  step(1, "import");
  console.log(JSON.stringify(await importSessionJsons()));
  console.log(JSON.stringify(await importVerification()));
  step(2, "consolidate + discrepancies");
  const { projects, shared } = await consolidate();
  console.log(JSON.stringify(await writeDiscrepancies(projects, shared)));
  step(3, apply ? "merge" : "merge (dry-run)");
  let changes = 0;
  for (const cons of projects) {
    const r = await mergeProject(cons, { dryRun: !apply });
    changes += r.changes.length;
    if (!apply) console.log(formatReport(r));
  }
  console.log(`[dd:all] merge ${apply ? "applied" : "dry-run"}: ${changes} change(s)`);
  step(4, "risk");
  if (apply) {
    let stored = 0;
    for (const cons of projects) {
      try {
        if ((await computeAndStoreRisk(cons.registrationNo, { consolidated: cons })).stored) stored++;
      } catch (e) {
        console.log(`  ${cons.registrationNo}: ${e instanceof Error ? e.message : e}`);
      }
    }
    console.log(`[dd:all] risk stored: ${stored}`);
  } else console.log("[dd:all] risk skipped in dry-run (L3 not written)");
  step(5, "done");
});
