"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/authz";
import { execute } from "@/lib/db";
import { runMonitor } from "@/lib/monitor/checks";
import { MONITOR_CONFIG } from "@/lib/monitor/config";
import { persistReport } from "@/lib/monitor/persist";
import { poolQuery, secondsSinceLastRun } from "@/lib/monitor/read";
import { hit } from "@/lib/rate-limit";

export type RunState = { ok?: boolean; message?: string };

/** Base URL the server probes itself on. Fixed by configuration, never taken from request headers. */
const selfBaseUrl = () => process.env.MONITOR_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;

export async function runChecksNow(_prev: RunState, _form: FormData): Promise<RunState> {
  void _prev;
  void _form;
  let me;
  try {
    me = await assertRole("admin");
  } catch {
    return { ok: false, message: "Not authorised." };
  }
  const gap = MONITOR_CONFIG.runs.adminMinIntervalS;
  // Two limits: per process (also blocks double-clicks while a run is in flight) and global via the DB
  // (any run, including the scheduled one, within the interval).
  const limited = hit("monitor-run", 1, gap * 1000);
  if (!limited.ok) return { ok: false, message: `Checks ran recently. Try again in ${limited.retryAfterS} s.` };
  const since = await secondsSinceLastRun().catch(() => null);
  if (since != null && since < gap) return { ok: false, message: `Checks ran ${since} s ago. Try again in ${gap - since} s.` };

  try {
    const report = await runMonitor({ q: poolQuery, baseUrl: selfBaseUrl(), trigger: "admin" });
    const saved = await persistReport(report, poolQuery);
    await execute(
      "INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, 'monitor.run', 'monitor_run', ?, ?)",
      [me.id, String(saved.id ?? ""), JSON.stringify({ overall: report.overall, counts: report.counts })],
    ).catch(() => {});
    revalidatePath("/admin/health");
    return {
      ok: report.overall !== "fail",
      message: `Checks finished: ${report.counts.ok} ok, ${report.counts.warn} warn, ${report.counts.fail} fail.`,
    };
  } catch (e) {
    console.error("[admin/health] run failed", e instanceof Error ? e.message : e);
    return { ok: false, message: "The check run failed. See the server log." };
  }
}
