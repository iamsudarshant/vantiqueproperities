import { describe, expect, it } from "vitest";
import { SlidingWindowLimiter } from "./limiter";
import { ADDRESS_FACTOR, browserKey, consumeVisitor } from "./visitor-limit";

const policy = { name: "t", limit: 5, windowMs: 60_000 };
const ua = (i: number) => `Mozilla/5.0 (Linux; Android 14; Phone ${i}) Chrome/131`;

describe("per-visitor limits behind carrier-grade NAT (2026-11-25)", () => {
  it("each browser on a shared address has its own limit", () => {
    const l = new SlidingWindowLimiter();
    for (let k = 0; k < 5; k++) expect(consumeVisitor(l, "49.36.10.20", ua(1), policy).ok).toBe(true);
    expect(consumeVisitor(l, "49.36.10.20", ua(1), policy).ok).toBe(false);
    expect(consumeVisitor(l, "49.36.10.20", ua(2), policy).ok).toBe(true);
  });
  it("the whole address is capped at ADDRESS_FACTOR x the limit (User-Agent rotation does not help)", () => {
    const l = new SlidingWindowLimiter();
    let ok = 0;
    for (let i = 0; i < 1000; i++) if (consumeVisitor(l, "49.36.10.20", ua(i), policy).ok) ok++;
    expect(ok).toBe(policy.limit * ADDRESS_FACTOR);
  });
  it("IPv6 addresses in one /64 share both buckets", () => {
    const l = new SlidingWindowLimiter();
    for (let k = 0; k < 5; k++) expect(consumeVisitor(l, `2001:db8:1:2::${k + 1}`, ua(1), policy).ok).toBe(true);
    expect(consumeVisitor(l, "2001:db8:1:2::ff", ua(1), policy).ok).toBe(false);
  });
  it("browser keys are short hashes, never the User-Agent text", () => {
    expect(browserKey(ua(1))).toHaveLength(12);
    expect(browserKey(ua(1))).not.toContain("Android");
    expect(browserKey(null)).toBe(browserKey(""));
  });
});
