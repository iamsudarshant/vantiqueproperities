import { describe, expect, it } from "vitest";
import { backoffMs, shouldRetry } from "./queue";
import { computeBatchStats, evaluateStopRule, formatProgress, type JobOutcome } from "./stats";
import { cleanReraId, splitReraInput, validateReraIds } from "./validate";

const job = (source: string, status: JobOutcome["status"], o: Partial<JobOutcome> = {}): JobOutcome => ({
  source, status, error_code: null, attempts: 1, meta: { dispatched: true, duration_ms: 2000, fill_rate: 1 }, ...o,
});

describe("computeBatchStats", () => {
  it("counts outcomes, failures by error code, blocked/manual by source and averages", () => {
    const s = computeBatchStats([
      job("a", "done"),
      job("a", "done", { meta: { dispatched: true, duration_ms: 4000, fill_rate: 0.5 } }),
      job("a", "failed", { error_code: "http_5xx" }),
      job("b", "blocked_captcha", { meta: { dispatched: false, gate: "x" }, error_code: "source_blocked_captcha" }),
      job("c", "manual_queue", { meta: { dispatched: false }, error_code: "manual_only" }),
      job("d", "queued", { meta: { dispatched: false }, error_code: "no_agent_registered" }),
      job("e", "skipped_policy", { meta: { dispatched: false }, error_code: "policy_excluded" }),
    ]);
    expect(s.total).toBe(7);
    expect(s.completed).toBe(2);
    expect(s.dispatched).toBe(3);
    expect(s.failed_by_error).toEqual({ http_5xx: 1 });
    expect(s.blocked_by_source).toEqual({ b: 1 });
    expect(s.manual_by_source).toEqual({ c: 1 });
    expect(s.awaiting_adapter_by_source).toEqual({ d: 1 });
    expect(s.skipped_by_source).toEqual({ e: 1 });
    expect(s.per_source.a.failure_rate).toBeCloseTo(1 / 3, 3);
    expect(s.per_source.a.fill_rate).toBe(0.75);
    expect(s.avg_seconds_per_task).toBeCloseTo(2.67, 2);
    expect(s.top_errors.map((e) => e.code)).toHaveLength(3);
    expect(s.top_errors[0].fix).toBeTruthy();
  });
});

describe("stop rule", () => {
  const stats = (failed: number, of: number, fill = 1) =>
    computeBatchStats([
      ...Array.from({ length: of - failed }, () => job("src", "done", { meta: { dispatched: true, duration_ms: 1, fill_rate: fill } })),
      ...Array.from({ length: failed }, () => job("src", "failed", { error_code: "x" })),
    ]);

  it("halts when a source fails > 20% in two consecutive batches", () => {
    const prev = stats(3, 10).per_source;
    expect(evaluateStopRule(stats(3, 10), prev).halt).toBe(true);
    expect(evaluateStopRule(stats(3, 10), {}).halt).toBe(false); // first bad batch only
    expect(evaluateStopRule(stats(2, 10), prev).halt).toBe(false); // exactly 20% is not above
    expect(evaluateStopRule(stats(3, 10), stats(1, 10).per_source).halt).toBe(false);
  });

  it("halts when the parser fill rate drops by more than 10 points", () => {
    const prev = stats(0, 10, 0.9).per_source;
    const d = evaluateStopRule(stats(0, 10, 0.75), prev);
    expect(d.halt).toBe(true);
    expect(d.reasons[0]).toMatch(/layout/);
    expect(evaluateStopRule(stats(0, 10, 0.85), prev).halt).toBe(false);
  });

  it("formats a progress report with the stop message", () => {
    const s = stats(3, 10);
    const text = formatProgress({
      phase: 1, batchId: 9, batchNo: 2, batchesTotal: 5, final: true, stats: s, remainingTasks: 100, awaitingAdapter: 0, etaSeconds: 3600,
      stop: evaluateStopRule(s, s.per_source),
    });
    expect(text).toMatch(/batch 2\/5/);
    expect(text).toMatch(/ETA 60 min/);
    expect(text).toMatch(/STOP/);
  });
});

describe("retry backoff", () => {
  it("is exponential and capped at 3 attempts", () => {
    expect(backoffMs(1)).toBe(60_000);
    expect(backoffMs(2)).toBe(120_000);
    expect(backoffMs(3)).toBe(240_000);
    expect(backoffMs(20)).toBe(30 * 60_000);
    expect(shouldRetry(1)).toBe(true);
    expect(shouldRetry(2)).toBe(true);
    expect(shouldRetry(3)).toBe(false);
  });
});

describe("RERA ID validation (app pattern, not the spec's ^P5\\d{10}$)", () => {
  it("accepts 12-character and 15-character IDs, trims, uppercases and dedupes", () => {
    const r = validateReraIds([" p51800046272 ", "PR1234567890123", "PM1100002500001", "P51800046272", "P5180004627", "X51800046272", "", "# comment"]);
    expect(r.valid).toEqual(["P51800046272", "PR1234567890123", "PM1100002500001"]);
    expect(r.rejects).toEqual([
      { line: 4, input: "P51800046272", reason: "duplicate" },
      { line: 5, input: "P5180004627", reason: "invalid_format" },
      { line: 6, input: "X51800046272", reason: "invalid_format" },
    ]);
  });

  it("cleans quotes and splits lists and CSVs", () => {
    expect(cleanReraId('"p51800046272"')).toBe("P51800046272");
    expect(splitReraInput("P1, P2;P3\nP4")).toEqual(["P1", "P2", "P3", "P4"]);
    expect(splitReraInput("name,rera_id\nA,P51800046272\nB,P51700078831")).toEqual(["P51800046272", "P51700078831"]);
  });
});
