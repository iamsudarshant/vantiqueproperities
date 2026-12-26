/**
 * Run a pipeline phase: gate each queued job on source_registry.access, dispatch runnable jobs to their
 * registered adapters (≤ 4 per domain, 2–3 s between requests), validate hand-offs, persist with provenance,
 * retry up to 3 times with backoff, checkpoint and report after every batch, and apply the stop rule.
 *
 *   npm run pipeline:run -- --phase 0                    all open batches of phase 0
 *   npm run pipeline:run -- --phase 1 --limit 25         at most 25 adapter tasks
 *   npm run pipeline:run -- --phase 1 --rera P51800046272,P51700078831   only these projects (planned if needed)
 *   npm run pipeline:run -- --phase 0 --dry-run          what would happen; nothing is written or fetched
 *   npm run pipeline:run -- --phase 1 --force-entry      start although the entry condition is not met (recorded)
 *   npm run pipeline:run -- --requeue-failed --phase 1   put failed jobs back in the queue (attempts reset), then run
 *   npm run pipeline:run -- --ack-stop "reason"          record a human decision after the stop rule halted a run
 *   npm run pipeline:run -- --adapter path/to/adapter.ts  load an adapter module (repeatable)
 *   --no-wait  do not wait for retries scheduled in the future (they run on the next invocation)
 */
import os from "node:os";
import { pool } from "../src/lib/db";
import { listAgents } from "../src/lib/pipeline/agent";
import { loadAdapters } from "../src/lib/pipeline/adapters";
import { acknowledgeStop, pendingStop, runPhase } from "../src/lib/pipeline/orchestrator";
import { requeue } from "../src/lib/pipeline/queue";
import { splitReraInput } from "../src/lib/pipeline/validate";
import { arg, flag, loadCliAdapters } from "./pipeline-args";

async function main() {
  const actor = `cli:${os.userInfo().username}`;
  const ack = arg("--ack-stop");
  if (ack !== null) {
    const stop = await pendingStop();
    if (!stop) return console.log("No pending stop.");
    if (ack.trim().length < 5) throw new Error("--ack-stop needs a short note describing the decision (≥ 5 characters).");
    await acknowledgeStop(stop.batchId, ack, actor);
    return console.log(`Stop on phase ${stop.phase} batch ${stop.batchNo} acknowledged: "${ack}". Runs may continue.`);
  }
  const phase = Number(arg("--phase") ?? 0);
  await loadAdapters();
  const loaded = await loadCliAdapters();
  if (loaded.length) console.log(`Loaded adapter module(s): ${loaded.join(", ")}`);
  const agents = listAgents().filter((a) => a.phase === phase);
  console.log(`Adapters registered for phase ${phase}: ${agents.length ? agents.map((a) => `${a.agent.code}/${a.source}`).join(", ") : "none"}`);
  if (flag("--requeue-failed")) console.log(`Re-queued ${await requeue(phase)} failed job(s).`);
  const rera = arg("--rera");
  const r = await runPhase({
    phase,
    limit: arg("--limit") ? Number(arg("--limit")) : undefined,
    reraIds: rera ? splitReraInput(rera).filter(Boolean) : undefined,
    dryRun: flag("--dry-run"),
    forceEntry: flag("--force-entry"),
    waitForRetries: !flag("--no-wait"),
    actor,
    log: (m) => console.log(m),
    onReport: (_r, text) => console.log(`\n${text}\n`),
  });
  if (r.plan && (r.plan.jobsNew || r.plan.rejects.length)) {
    console.log(`Planned ${r.plan.jobsNew} new job(s); ${r.plan.rejects.length} rejected input value(s)${r.plan.rejectsPath ? ` → ${r.plan.rejectsPath}` : ""}.`);
  }
  if (r.dryRun) {
    console.log(`Would dispatch: ${Object.entries(r.wouldRun).map(([k, v]) => `${k} ${v}`).join(", ") || "nothing"}`);
  }
  console.log(r.message);
  if (r.exit) {
    console.log(`Exit criteria for phase ${phase}: ${r.exit.met ? "MET" : "not met"}`);
    for (const c of r.exit.criteria) console.log(`  ${c.met ? "ok " : "NO "} ${c.label}: ${c.value} (target ${c.target})`);
  }
  if (r.stoppedBy === "halted" || r.stoppedBy === "stop_pending" || r.stoppedBy === "entry_not_met") process.exitCode = 2;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.stack ?? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
