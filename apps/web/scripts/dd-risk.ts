/**
 * Due-diligence stages 9–10: compute the §4 risk assessment for every registration with captures (or --rera=…) and
 * store a new risk_assessments version only when the inputs hash changed.
 *   npm run dd:risk [-- --rera=P51800000373] [-- --dry-run] [-- --report]
 */
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { consolidate } from "../src/lib/dd/consolidate";
import { progressReporter } from "../src/lib/dd/progress";
import { computeAndStoreRisk } from "../src/lib/dd/risk-store";
import { flag, opt, run } from "./dd-args";

run(async () => {
  const one = opt("rera");
  const { projects } = await consolidate({ reraId: one ?? undefined });
  const regs = projects.length ? projects.map((x) => x.registrationNo) : [""];
  const [known] = await pool().query<RowDataPacket[]>("SELECT rera_id FROM rera_registrations WHERE rera_id IN (?)", [regs]);
  const ok = new Set(known.map((k) => k.rera_id));
  const list = projects.filter((x) => ok.has(x.registrationNo));
  const p = progressReporter("risk", list.length);
  const tally: Record<string, number> = {};
  let stored = 0;
  for (const cons of list) {
    const r = await computeAndStoreRisk(cons.registrationNo, { consolidated: cons, dryRun: flag("dry-run") });
    if (r.stored) stored++;
    tally[r.report.verdict] = (tally[r.report.verdict] ?? 0) + 1;
    if (flag("report") || one) {
      const db = r.report.dealBreakers.length ? ` — ${r.report.dealBreakers.map((d) => d.text).join("; ")}` : "";
      console.log(`  ${cons.registrationNo}: ${r.report.totalScore} ${r.report.band}, coverage ${r.report.coverage}, ${r.report.verdict}${db}`);
    }
    p.tick(cons.registrationNo);
  }
  p.done({ assessed: list.length, stored, verdicts: tally });
});
