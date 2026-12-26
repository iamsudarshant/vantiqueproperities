import { describe, expect, it } from "vitest";
import { BULK_MAX_IDS, bulkNumInputSchema, bulkStrInputSchema, bulkSummary, runBulk } from "./batch";

const clock = (stepMs: number) => {
  let t = 0;
  return () => (t += stepMs);
};

describe("runBulk (selected ids)", () => {
  it("calls the single-item function once per unique id and counts failures", async () => {
    const seen: number[] = [];
    const r = await runBulk({ ids: [1, 2, 2, 3, 4] }, async (id) => {
      seen.push(id);
      if (id === 3) throw new Error("already reviewed");
    });
    expect(seen).toEqual([1, 2, 3, 4]);
    expect(r).toMatchObject({ ok: 3, failed: 1, stoppedBy: "done", remainingIds: [] });
    expect(r.errors).toEqual([{ id: 3, message: "already reviewed" }]);
  });
  it("stops at the time budget and returns the unprocessed ids", async () => {
    const r = await runBulk({ ids: [1, 2, 3, 4, 5] }, async () => {}, { budgetMs: 25, now: clock(10) });
    expect(r.stoppedBy).toBe("budget");
    expect(r.ok + r.remainingIds.length).toBe(5);
    expect(r.remainingIds.length).toBeGreaterThan(0);
  });
  it("never processes more than the per-request cap", async () => {
    const ids = Array.from({ length: BULK_MAX_IDS + 5 }, (_, i) => i + 1);
    let n = 0;
    const r = await runBulk({ ids }, async () => void n++);
    expect(n).toBe(BULK_MAX_IDS);
    expect(r).toMatchObject({ stoppedBy: "cap", remainingIds: [1001, 1002, 1003, 1004, 1005] });
  });
});

describe("runBulk (all matching filter)", () => {
  const all = Array.from({ length: 250 }, (_, i) => i + 1);
  const fetch = async (after: number | null, limit: number) => all.filter((id) => id > (after ?? 0)).slice(0, limit);

  it("reads batches of 100 after a cursor until nothing is left", async () => {
    const limits: number[] = [];
    const r = await runBulk<number>({ fetch: async (a, l) => (limits.push(l), fetch(a, l)), after: null }, async () => {});
    expect(r).toMatchObject({ ok: 250, failed: 0, stoppedBy: "done", cursor: 250 });
    expect(limits).toEqual([100, 100, 100, 100]);
  });
  it("moves the cursor past failures so Continue does not retry them forever", async () => {
    const odd = async (id: number) => {
      if (id % 2) throw new Error("x");
    };
    const r1 = await runBulk({ fetch, after: null }, odd, { budgetMs: 105, now: clock(1) });
    expect(r1.stoppedBy).toBe("budget");
    const r2 = await runBulk({ fetch, after: r1.cursor as number | null }, odd);
    expect(r1.ok + r2.ok).toBe(125);
    expect(r1.failed + r2.failed).toBe(125);
    expect(r2.stoppedBy).toBe("done");
  });
  it("respects the cap in filter mode too", async () => {
    const endless = async (after: number | null, limit: number) => Array.from({ length: limit }, (_, i) => (after ?? 0) + i + 1);
    const r = await runBulk({ fetch: endless, after: null }, async () => {}, { maxItems: 300 });
    expect(r).toMatchObject({ ok: 300, stoppedBy: "cap", cursor: 300 });
  });
  it("keeps at most 20 error samples", async () => {
    const r = await runBulk({ fetch, after: null }, async () => {
      throw new Error("no");
    });
    expect(r.failed).toBe(250);
    expect(r.errors).toHaveLength(20);
  });
});

describe("bulk input validation", () => {
  it("accepts ids up to the cap and refuses more, bad ids and odd decisions", () => {
    expect(bulkNumInputSchema.safeParse({ mode: "ids", decision: "approve", ids: [1, 2] }).success).toBe(true);
    expect(bulkNumInputSchema.safeParse({ mode: "ids", decision: "approve", ids: Array.from({ length: 1001 }, (_, i) => i + 1) }).success).toBe(false);
    expect(bulkNumInputSchema.safeParse({ mode: "ids", decision: "approve", ids: [0] }).success).toBe(false);
    expect(bulkNumInputSchema.safeParse({ mode: "ids", decision: "approve", ids: ["1"] }).success).toBe(false);
    expect(bulkNumInputSchema.safeParse({ mode: "ids", decision: "DROP TABLE", ids: [1] }).success).toBe(false);
    expect(bulkNumInputSchema.safeParse({ mode: "all", decision: "reject", filter: { q: "x", min: "0.8" }, after: null }).success).toBe(true);
    expect(bulkNumInputSchema.safeParse({ mode: "all", decision: "reject", filter: { "bad key": "x" } }).success).toBe(false);
    expect(bulkStrInputSchema.safeParse({ mode: "ids", decision: "confirm", ids: ["project_brand:LODHA"] }).success).toBe(true);
  });
  it("formats the status line", () => {
    expect(bulkSummary("Approved", { ok: 1200, failed: 3, remaining: 40 })).toBe("Approved 1,200, failed 3, remaining 40.");
  });
});
