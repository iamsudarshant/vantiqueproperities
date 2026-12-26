import "server-only";
import { execute } from "../db";
import { bulkSummary, runBulk, type BulkInput, type BulkKey, type BulkResult } from "./batch";

/**
 * Runs one bounded bulk request and writes ONE summary audit_log row (action `bulk.<decision>`) on top of the
 * per-item rows the single-item functions already write.
 */
export async function executeBulk<K extends BulkKey>(o: {
  input: BulkInput;
  actorId: number;
  /** audit entity_type, e.g. "location_candidate". */
  entityType: string;
  /** Past-tense verb for the status line, e.g. "Approved". */
  verb: string;
  each: (id: K) => Promise<unknown>;
  /** "all" mode: next ids matching the filter, ordered ascending, strictly after `after`. */
  fetchAfter: (after: K | null, limit: number) => Promise<K[]>;
  /** "all" mode: how many still match the filter after `after`. */
  countAfter: (after: K | null) => Promise<number>;
  /** Server-side description of the filter that was applied (stored in the audit row). */
  filterApplied?: unknown;
}): Promise<BulkResult> {
  const { input } = o;
  const run =
    input.mode === "ids"
      ? await runBulk<K>({ ids: input.ids as K[] }, o.each)
      : await runBulk<K>({ fetch: o.fetchAfter, after: ((input.after ?? null) as K | null) }, o.each);
  const remaining = input.mode === "ids" ? run.remainingIds.length : run.stoppedBy === "done" ? 0 : await o.countAfter(run.cursor);
  await execute("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, ?, ?, ?)", [
    o.actorId,
    `bulk.${input.decision}`.slice(0, 60),
    o.entityType.slice(0, 40),
    "bulk",
    JSON.stringify({
      mode: input.mode,
      decision: input.decision,
      ok: run.ok,
      failed: run.failed,
      remaining,
      stoppedBy: run.stoppedBy,
      requestedIds: input.mode === "ids" ? input.ids.length : undefined,
      after: input.mode === "all" ? input.after ?? null : undefined,
      filter: input.filter ?? null,
      filterApplied: o.filterApplied ?? null,
      note: input.note?.slice(0, 500) || undefined,
      errors: run.errors.slice(0, 10).map((e) => ({ id: e.id, message: e.message.slice(0, 200) })),
    }),
  ]);
  const errs = run.errors.slice(0, 5).map((e) => `#${e.id}: ${e.message}`);
  return {
    ok: true,
    message: bulkSummary(o.verb, { ok: run.ok, failed: run.failed, remaining }),
    done: run.ok,
    failed: run.failed,
    remaining,
    after: input.mode === "all" ? run.cursor : undefined,
    remainingIds: input.mode === "ids" ? run.remainingIds : undefined,
    errors: errs,
  };
}

export function bulkFail(e: unknown): BulkResult {
  return { ok: false, message: e instanceof Error ? e.message : "Bulk action failed.", done: 0, failed: 0, remaining: 0 };
}
