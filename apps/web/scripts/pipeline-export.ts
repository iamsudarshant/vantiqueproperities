/**
 * Pipeline exports into data/pipeline/reports/:
 *   manual_review_queue.csv   jobs in manual_queue / blocked_captcha / blocked_auth + open conflict_log rows
 *   pilot_report.md           Phase 0 figures (sample, tasks by source, fill rate, reference check, 50k estimate)
 *   progress_summary.md/.json every planned phase: jobs by status and source, exit criteria, stop state
 *
 *   npm run pipeline:export                 all three
 *   npm run pipeline:export -- --manual-queue | --pilot | --progress
 */
import { pool } from "../src/lib/db";
import { writeManualQueueCsv, writePilotReport, writeProgressSummary } from "../src/lib/pipeline/exports";
import { flag } from "./pipeline-args";

async function main() {
  const only = ["--manual-queue", "--pilot", "--progress"].filter(flag);
  const want = (f: string) => !only.length || only.includes(f);
  if (want("--manual-queue")) console.log(`Manual-review queue → ${await writeManualQueueCsv()}`);
  if (want("--pilot")) console.log(`Pilot report → ${await writePilotReport()}`);
  if (want("--progress")) console.log(`Progress summary → ${(await writeProgressSummary()).join(", ")}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
