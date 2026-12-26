/**
 * Due-diligence stage 8 (application update): consolidated values → rera_* / litigation / documents / location
 * candidates. DRY-RUN BY DEFAULT: everything runs in a transaction that is rolled back and the diff is printed.
 *   npm run dd:merge                          dry-run, all registrations
 *   npm run dd:merge -- --rera=P51800000373   one registration
 *   npm run dd:merge -- --apply               commit (audit_log row per write)
 *   npm run dd:merge -- --verify              verification stage: dry-run totals only
 *   npm run dd:merge -- --only=location       coordinates only (location candidates / location research), no rera_* writes
 */
import { consolidate } from "../src/lib/dd/consolidate";
import { formatReport, mergeProject } from "../src/lib/dd/merge";
import { progressReporter } from "../src/lib/dd/progress";
import { flag, opt, run } from "./dd-args";

run(async () => {
  const apply = flag("apply") && !flag("verify");
  const quiet = flag("verify") || flag("quiet");
  const { projects } = await consolidate({ reraId: opt("rera") ?? undefined });
  const p = progressReporter(apply ? "merge" : "merge-dry-run", projects.length);
  const totals = { projects: projects.length, changes: 0, conflicts: 0, skipped: 0, newProjectCandidates: [] as string[], locationCandidates: 0, locationFlagged: 0 };
  for (const cons of projects) {
    const r = await mergeProject(cons, { dryRun: !apply, only: opt("only") === "location" ? "location" : undefined });
    totals.changes += r.changes.length;
    totals.conflicts += r.conflicts.length;
    totals.skipped += r.skipped.length;
    if (r.newProjectCandidate) totals.newProjectCandidates.push(r.registrationNo);
    if (r.location.action === "candidate") totals.locationCandidates++;
    if (r.location.action === "flagged") totals.locationFlagged++;
    if (!quiet) console.log(formatReport(r));
    p.tick(r.registrationNo);
  }
  p.done(totals);
  if (!apply) console.log("[dd:merge] DRY-RUN: nothing was written. Re-run with --apply to commit.");
});
