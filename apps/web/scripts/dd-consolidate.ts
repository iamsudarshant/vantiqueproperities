/**
 * Due-diligence stages 4–5: group captures by registration number, diff captures of the same registration, list
 * missing required fields, flag shared coordinates. With --write, discrepancies go to conflict_log (never resolved).
 *   npm run dd:consolidate [-- --write] [-- --rera=P51800000373] [-- --verbose]
 */
import { consolidate, writeDiscrepancies } from "../src/lib/dd/consolidate";
import { progressReporter } from "../src/lib/dd/progress";
import { flag, opt, run } from "./dd-args";

run(async () => {
  const { projects, noRegistration, shared } = await consolidate({ reraId: opt("rera") ?? undefined });
  console.log(
    `[dd:consolidate] ${projects.length} registration(s), ${projects.reduce((a, p) => a + p.captures.length, 0)} capture(s); ` +
      `${noRegistration.length} capture(s) without a registration number (never joined)`,
  );
  for (const p of projects.filter((x) => x.captures.length > 1 || flag("verbose"))) {
    const names = p.captures.map((c) => c.file.split("/").pop()).join(" + ");
    console.log(`  ${p.registrationNo}: ${names} → ${p.conflicts.length} conflict(s)${p.conflicts.length ? `: ${p.conflicts.map((c) => c.field).join(", ")}` : ""}`);
  }
  for (const [k, regs] of shared) console.log(`  shared coordinates ${k}: ${regs.join(", ")}`);
  const missing: Record<string, number> = {};
  for (const p of projects) for (const m of p.missing) missing[`${m.field} (${m.state})`] = (missing[`${m.field} (${m.state})`] ?? 0) + 1;
  console.log(`[dd:consolidate] missing required fields: ${JSON.stringify(missing)}`);
  if (flag("write") || flag("discrepancies")) {
    const pr = progressReporter("discrepancies", projects.length);
    pr.done(await writeDiscrepancies(projects, shared, (r) => pr.tick(r)));
  } else console.log("[dd:consolidate] read-only (pass --write to record discrepancies in conflict_log)");
});
