import { describe, expect, it } from "vitest";
import { scaled, SlidingWindowLimiter, type LimitPolicy } from "./limiter";

function clock(start = 1_000_000_000_000) {
  let t = start;
  return { now: () => t, set: (v: number) => (t = v), add: (ms: number) => (t += ms) };
}

const P: LimitPolicy = { name: "t", limit: 10, windowMs: 60_000 };

describe("SlidingWindowLimiter", () => {
  it("allows up to the limit, then 429s with a Retry-After", () => {
    const c = clock(60_000 * 1000); // window-aligned
    const l = new SlidingWindowLimiter(c.now);
    for (let i = 0; i < 10; i++) expect(l.consume("ip", P).ok).toBe(true);
    const r = l.consume("ip", P);
    expect(r.ok).toBe(false);
    expect(r.retryAfterS).toBeGreaterThan(0);
    expect(r.retryAfterS).toBeLessThanOrEqual(60);
  });

  it("does not allow a 2x burst across a fixed-window boundary", () => {
    const c = clock(60_000 * 1000);
    const l = new SlidingWindowLimiter(c.now);
    c.add(59_000); // end of window 1
    for (let i = 0; i < 10; i++) expect(l.consume("ip", P).ok).toBe(true);
    c.add(2_000); // just past the boundary: most of the previous window still counts
    expect(l.consume("ip", P).ok).toBe(false);
    c.add(60_000); // a full window later everything has slid out
    expect(l.consume("ip", P).ok).toBe(true);
  });

  it("frees capacity gradually as the previous window slides out", () => {
    const c = clock(60_000 * 1000);
    const l = new SlidingWindowLimiter(c.now);
    for (let i = 0; i < 10; i++) l.consume("ip", P);
    c.add(60_000 + 30_000); // half of the previous window remains -> ~5 counted
    let ok = 0;
    for (let i = 0; i < 10; i++) if (l.consume("ip", P).ok) ok++;
    expect(ok).toBe(5);
  });

  it("enforces the burst policy independently", () => {
    const c = clock(60_000 * 1000);
    const l = new SlidingWindowLimiter(c.now);
    const p: LimitPolicy = { name: "b", limit: 100, windowMs: 60_000, burst: { limit: 5, windowMs: 10_000 } };
    for (let i = 0; i < 5; i++) expect(l.consume("ip", p).ok).toBe(true);
    expect(l.consume("ip", p).ok).toBe(false);
    c.add(20_000);
    expect(l.consume("ip", p).ok).toBe(true);
  });

  it("weights requests (prefetch = 0.2) and keeps keys separate", () => {
    const c = clock(60_000 * 1000);
    const l = new SlidingWindowLimiter(c.now);
    for (let i = 0; i < 50; i++) expect(l.consume("a", P, 0.2).ok).toBe(true);
    expect(l.consume("a", P, 0.2).ok).toBe(false);
    expect(l.consume("b", P).ok).toBe(true);
  });

  it("does not consume when rejected, and bounds memory", () => {
    const c = clock(60_000 * 1000);
    const l = new SlidingWindowLimiter(c.now, 100);
    for (let i = 0; i < 10; i++) l.consume("ip", P);
    for (let i = 0; i < 50; i++) l.consume("ip", P);
    expect(l.peek("ip", P)).toBe(10);
    c.add(10 * 60_000);
    for (let i = 0; i < 300; i++) l.consume(`k${i}`, P);
    expect(l.size).toBeLessThanOrEqual(101);
  });

  it("scales by RATE_LIMIT_MULTIPLIER", () => {
    expect(scaled({ ...P, burst: { limit: 2, windowMs: 1000 } }, 50)).toMatchObject({ limit: 500, burst: { limit: 100 } });
  });
});
