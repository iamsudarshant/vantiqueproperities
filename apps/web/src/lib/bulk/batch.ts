/**
 * Bulk-action engine (pure; no DB). Calls the existing single-item function for every id, so each item keeps its
 * own validation, provenance and per-item audit row. Work is bounded per request: at most BULK_MAX_IDS items and a
 * ~50 s time budget; the caller returns a cursor / the remaining ids so the UI can offer "Continue".
 *
 * Two sources:
 *  - ids:   explicit selection (≤ 1000). Unprocessed ids are returned in `remainingIds`.
 *  - fetch: "all matching the current filter", read in batches of `batchSize` ordered by id after a cursor. Items that
 *           fail stay in their queue but the cursor moves past them, so a Continue never retries them forever.
 */
import { z } from "zod";

export const BULK_MAX_IDS = 1000;
export const BULK_BATCH_SIZE = 100;
export const BULK_BUDGET_MS = 50_000;
const MAX_ERRORS = 20;

export type BulkKey = number | string;
export type BulkSource<K extends BulkKey> = { ids: K[] } | { fetch: (after: K | null, limit: number) => Promise<K[]>; after: K | null };

export type BulkRun<K extends BulkKey> = {
  ok: number;
  failed: number;
  /** First few failures (id + message) for the status line and the summary audit row. */
  errors: { id: K; message: string }[];
  /** "done": nothing left; "budget": time budget hit; "cap": per-request item cap hit. */
  stoppedBy: "done" | "budget" | "cap";
  /** fetch mode: last id attempted (pass back as `after` to continue). */
  cursor: K | null;
  /** ids mode: ids not attempted yet. */
  remainingIds: K[];
};

export async function runBulk<K extends BulkKey>(
  source: BulkSource<K>,
  each: (id: K) => Promise<unknown>,
  opts: { batchSize?: number; budgetMs?: number; maxItems?: number; now?: () => number } = {},
): Promise<BulkRun<K>> {
  const batchSize = Math.max(1, opts.batchSize ?? BULK_BATCH_SIZE);
  const budget = opts.budgetMs ?? BULK_BUDGET_MS;
  const maxItems = Math.min(opts.maxItems ?? BULK_MAX_IDS, BULK_MAX_IDS);
  const now = opts.now ?? Date.now;
  const started = now();
  const out: BulkRun<K> = { ok: 0, failed: 0, errors: [], stoppedBy: "done", cursor: "fetch" in source ? source.after : null, remainingIds: [] };

  const attempt = async (id: K) => {
    try {
      await each(id);
      out.ok++;
    } catch (e) {
      out.failed++;
      if (out.errors.length < MAX_ERRORS) out.errors.push({ id, message: e instanceof Error ? e.message : String(e) });
    }
  };
  const overBudget = () => now() - started >= budget;

  if ("ids" in source) {
    const ids = [...new Set(source.ids)].slice(0, maxItems);
    for (let i = 0; i < ids.length; i++) {
      if (overBudget()) {
        out.stoppedBy = "budget";
        out.remainingIds = ids.slice(i);
        return out;
      }
      await attempt(ids[i]);
    }
    if (source.ids.length > maxItems) {
      out.stoppedBy = "cap";
      out.remainingIds = [...new Set(source.ids)].slice(maxItems);
    }
    return out;
  }

  let processed = 0;
  for (;;) {
    if (processed >= maxItems) {
      out.stoppedBy = "cap";
      return out;
    }
    if (overBudget()) {
      out.stoppedBy = "budget";
      return out;
    }
    const batch = await source.fetch(out.cursor, Math.min(batchSize, maxItems - processed));
    if (batch.length === 0) return out;
    for (const id of batch) {
      if (overBudget()) {
        out.stoppedBy = "budget";
        return out;
      }
      await attempt(id);
      out.cursor = id;
      processed++;
    }
  }
}

/** Status line: "Approved 12, failed 1, remaining 40." */
export function bulkSummary(verb: string, r: { ok: number; failed: number; remaining: number }): string {
  return `${verb} ${r.ok.toLocaleString("en-IN")}, failed ${r.failed.toLocaleString("en-IN")}, remaining ${r.remaining.toLocaleString("en-IN")}.`;
}

/* ---------- Shared input validation for every bulk server action ---------- */

const filterValue = z.string().max(200);
export const bulkFilterSchema = z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,30}$/), filterValue).refine((o) => Object.keys(o).length <= 20);

const base = {
  decision: z.string().regex(/^[a-z_]{1,30}$/),
  note: z.string().max(1000).optional(),
  attest: z.boolean().optional(),
  filter: bulkFilterSchema.optional(),
};
const numId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const strId = z.string().min(1).max(160);

/** Numeric-id queues. Either `ids` (≤ 1000) or `all: true` (+ optional cursor). */
export const bulkNumInputSchema = z.union([
  z.object({ ...base, mode: z.literal("ids"), ids: z.array(numId).min(1).max(BULK_MAX_IDS) }),
  z.object({ ...base, mode: z.literal("all"), after: numId.nullable().optional() }),
]);
/** String-id queues (brand suggestions). */
export const bulkStrInputSchema = z.union([
  z.object({ ...base, mode: z.literal("ids"), ids: z.array(strId).min(1).max(BULK_MAX_IDS) }),
  z.object({ ...base, mode: z.literal("all"), after: strId.nullable().optional() }),
]);
export type BulkNumInput = z.infer<typeof bulkNumInputSchema>;
export type BulkStrInput = z.infer<typeof bulkStrInputSchema>;
export type BulkInput = BulkNumInput | BulkStrInput;

export type BulkResult = {
  ok: boolean;
  message: string;
  done: number;
  failed: number;
  remaining: number;
  /** Pass back to continue ("all" mode). */
  after?: BulkKey | null;
  /** Pass back to continue ("ids" mode). */
  remainingIds?: BulkKey[];
  errors?: string[];
};
