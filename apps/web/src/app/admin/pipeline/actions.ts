"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { loadAdapters } from "@/lib/pipeline/adapters";
import { writeManualQueueCsv, writePilotReport, writeProgressSummary } from "@/lib/pipeline/exports";
import { acknowledgeStop, pendingStop, runPhase } from "@/lib/pipeline/orchestrator";
import { PHASE_NUMBERS } from "@/lib/pipeline/phases";
import { planPhase } from "@/lib/pipeline/planner";
import { requeue } from "@/lib/pipeline/queue";
import { formatDuration } from "@/lib/pipeline/stats";
import { splitReraInput } from "@/lib/pipeline/validate";

export type FormState = { ok?: boolean; message?: string };

const PATH = "/admin/pipeline";
/** "Run next batch" bounds: synchronous, so keep it short. */
const RUN_MAX_TASKS = 25;
const RUN_DEADLINE_MS = 60_000;

async function run(fn: (actor: string) => Promise<string>): Promise<FormState> {
  try {
    const user = await assertRole("admin");
    const message = await fn(user.label);
    revalidatePath(PATH);
    return { ok: true, message };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Action failed." };
  }
}

function phaseOf(form: FormData): number {
  const p = Number(form.get("phase"));
  if (!PHASE_NUMBERS.includes(p)) throw new Error("Unknown phase.");
  return p;
}

function optInt(form: FormData, key: string, max: number): number | undefined {
  const raw = String(form.get(key) ?? "").trim();
  if (!raw) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new Error(`${key === "pilot" ? "Pilot size" : "Limit"} must be a whole number from 1 to ${max.toLocaleString("en-IN")}.`);
  return n;
}

export async function planPhaseAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    await loadAdapters();
    const phase = phaseOf(form);
    const idsText = String(form.get("reraIds") ?? "").trim();
    const r = await planPhase({
      phase,
      pilot: phase === 0 ? (optInt(form, "pilot", 500) ?? 50) : undefined,
      reraIds: phase !== 0 && idsText ? splitReraInput(idsText).filter(Boolean) : undefined,
      limit: phase !== 0 ? optInt(form, "limit", 100_000) : undefined,
    });
    const rej = r.rejects.length ? ` ${r.rejects.length} input value(s) rejected (written to data/pipeline/input_rejects.csv).` : "";
    return `Phase ${phase}: ${r.jobsNew.toLocaleString("en-IN")} new task(s) in ${r.batches.length} batch(es) for ${r.projects.toLocaleString("en-IN")} project(s); ${r.jobsExisting.toLocaleString("en-IN")} already planned.${rej}`;
  });
}

export async function runBatchAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async (actor) => {
    await loadAdapters();
    const phase = phaseOf(form);
    const r = await runPhase({ phase, limit: RUN_MAX_TASKS, deadlineMs: RUN_DEADLINE_MS, maxBatches: 1, waitForRetries: false, actor: `admin:${actor}` });
    if (r.stoppedBy === "entry_not_met" || r.stoppedBy === "stop_pending" || r.stoppedBy === "no_work") throw new Error(r.message);
    const rep = r.reports.at(-1);
    const eta = rep ? ` Remaining runnable tasks ${rep.remainingTasks.toLocaleString("en-IN")}, ETA ${formatDuration(rep.etaSeconds)}.` : "";
    return `${r.message}${eta}`;
  });
}

export async function requeueFailedAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async () => {
    const phase = phaseOf(form);
    const n = await requeue(phase, ["failed"]);
    return `${n.toLocaleString("en-IN")} failed task(s) in phase ${phase} put back in the queue (attempts reset).`;
  });
}

export async function acknowledgeStopAction(_: FormState, form: FormData): Promise<FormState> {
  return run(async (actor) => {
    const note = String(form.get("note") ?? "").trim();
    if (note.length < 5) throw new Error("Describe the decision in at least 5 characters.");
    const stop = await pendingStop();
    if (!stop) throw new Error("There is no pending stop.");
    await acknowledgeStop(stop.batchId, note, `admin:${actor}`);
    return `Decision recorded for phase ${stop.phase} batch ${stop.batchNo}. Runs may continue.`;
  });
}

export async function writeReportsAction(): Promise<FormState> {
  return run(async () => {
    await writeManualQueueCsv();
    await writePilotReport();
    await writeProgressSummary();
    return "Reports written to data/pipeline/reports/ (manual_review_queue.csv, pilot_report.md, progress_summary.md/.json).";
  });
}
