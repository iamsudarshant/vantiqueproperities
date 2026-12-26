/**
 * Plan a pipeline phase: validated RERA IDs → pipeline_batches (500 projects each, priority
 * active → extended → completed → lapsed/revoked) and idempotent pipeline_jobs (phase, entity, source).
 *
 *   npm run pipeline:plan -- --phase 0 --pilot 50          Phase 0 pilot sample (includes P51800046272)
 *   npm run pipeline:plan -- --phase 1 --input ids.txt     RERA IDs from a file (one per line, or a CSV with a rera column)
 *   npm run pipeline:plan -- --phase 1 --rera P51800046272,P51700078831
 *   npm run pipeline:plan -- --phase 1 [--limit 1000]      the whole registry (first N in priority order)
 *   add --dry-run to see the plan without writing; --sources a,b to plan only some sources
 *
 * Invalid IDs are written to data/pipeline/input_rejects.csv.
 */
import { readFileSync } from "node:fs";
import { pool } from "../src/lib/db";
import { loadAdapters } from "../src/lib/pipeline/adapters";
import { planPhase } from "../src/lib/pipeline/planner";
import { splitReraInput } from "../src/lib/pipeline/validate";
import { arg, flag, loadCliAdapters } from "./pipeline-args";

async function main() {
  const phase = Number(arg("--phase") ?? NaN);
  if (!Number.isInteger(phase)) throw new Error("--phase is required (0–6)");
  await loadAdapters();
  await loadCliAdapters();
  const input = arg("--input");
  const rera = arg("--rera");
  const reraIds = input ? splitReraInput(readFileSync(input, "utf8")) : rera ? splitReraInput(rera) : undefined;
  const pilot = arg("--pilot");
  const r = await planPhase({
    phase,
    reraIds,
    pilot: pilot ? Number(pilot) : undefined,
    limit: arg("--limit") ? Number(arg("--limit")) : undefined,
    sources: arg("--sources")?.split(",").map((s) => s.trim()).filter(Boolean),
    dryRun: flag("--dry-run"),
  });
  console.log(`${r.dryRun ? "[dry run] " : ""}Phase ${r.phase}: ${r.projects} project(s), ${r.promoters} promoter(s)`);
  console.log(`Sources: ${r.sources.map((s) => `${s.agent}/${s.code} (${s.access}, per ${s.entityType})`).join(", ")}`);
  console.log(`Jobs: ${r.jobsNew} new, ${r.jobsExisting} already planned (idempotent).`);
  for (const b of r.batches) console.log(`  batch ${b.batchNo}${b.id ? ` (id ${b.id})` : ""}: ${b.entities} entities, ${b.jobsNew} jobs`);
  if (r.sample) {
    const cats = new Map<string, number>();
    for (const s of r.sample) cats.set(s.category, (cats.get(s.category) ?? 0) + 1);
    console.log(`Pilot sample: ${[...cats.entries()].map(([k, v]) => `${k} ${v}`).join(", ")}`);
  }
  if (r.rejects.length) console.log(`Rejected ${r.rejects.length} input value(s)${r.rejectsPath ? ` → ${r.rejectsPath}` : ""}: ${r.rejects.slice(0, 5).map((x) => `${x.input} (${x.reason})`).join(", ")}${r.rejects.length > 5 ? " …" : ""}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
