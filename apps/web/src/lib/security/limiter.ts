/**
 * In-memory sliding-window rate limiter (single host, no Redis: owner decision 4).
 *
 * Algorithm: sliding-window counter. Each key keeps the weighted count of the current fixed window and the previous
 * one; the effective count is `prev * (1 - elapsed/window) + current`. That smooths the burst a plain fixed window
 * allows at a boundary (2x the limit in a few ms) while staying O(1) per key. Weights are fractional, so a prefetch
 * can cost 0.2 of a page view. An optional burst policy (short window) runs alongside the main one.
 *
 * Store: a Map on globalThis, shared in-process by src/proxy.ts (Node runtime) and the route handlers. Not shared
 * across processes: with several instances each one enforces its own budget (documented limitation).
 * Fail-open: the limiter itself never throws on bad input; a non-finite limit disables the policy.
 */

export type LimitPolicy = {
  /** Bucket namespace, e.g. "page" or "map-cards". */
  name: string;
  /** Max weighted requests per window. */
  limit: number;
  windowMs: number;
  /** Optional short-window ceiling against bursts (e.g. 40 per 10 s). */
  burst?: { limit: number; windowMs: number };
};

export type LimitResult = { ok: boolean; retryAfterS: number; limit: number; remaining: number; policy: string };

type Bucket = { start: number; cur: number; prev: number };

export class SlidingWindowLimiter {
  private buckets = new Map<string, Bucket>();
  constructor(
    private readonly now: () => number = Date.now,
    private readonly maxKeys = 100_000,
  ) {}

  /** Effective count of `key` for `windowMs` at time t (without consuming). */
  private effective(key: string, windowMs: number, t: number): { b: Bucket; count: number } {
    let b = this.buckets.get(key);
    const winStart = Math.floor(t / windowMs) * windowMs;
    if (!b) {
      b = { start: winStart, cur: 0, prev: 0 };
      this.buckets.set(key, b);
    } else if (b.start !== winStart) {
      // Rolled over: one window back keeps `cur` as `prev`; further back resets both.
      b.prev = winStart - b.start === windowMs ? b.cur : 0;
      b.cur = 0;
      b.start = winStart;
    }
    const elapsed = (t - winStart) / windowMs;
    return { b, count: b.prev * (1 - elapsed) + b.cur };
  }

  private check(key: string, limit: number, windowMs: number, weight: number, t: number): { ok: boolean; retryAfterS: number; remaining: number } {
    const { b, count } = this.effective(key, windowMs, t);
    if (count + weight > limit + 1e-9) {
      // Time until enough of the previous window has slid out (or the current window ends).
      const winEnd = b.start + windowMs;
      let wait = winEnd - t;
      if (b.prev > 0 && b.cur + weight <= limit) {
        const needed = count + weight - limit; // weight of prev that must expire
        wait = Math.min(wait, Math.ceil((needed / b.prev) * windowMs));
      }
      return { ok: false, retryAfterS: Math.max(1, Math.ceil(wait / 1000)), remaining: 0 };
    }
    return { ok: true, retryAfterS: 0, remaining: Math.max(0, Math.floor(limit - count - weight)) };
  }

  /**
   * Consumes `weight` from `key` under `policy` (and its burst policy). Nothing is consumed when either check fails,
   * so a client that keeps hammering after a 429 does not extend its own ban indefinitely.
   */
  consume(key: string, policy: LimitPolicy, weight = 1): LimitResult {
    const t = this.now();
    const w = Number.isFinite(weight) && weight > 0 ? weight : 1;
    if (!Number.isFinite(policy.limit) || policy.limit <= 0) return { ok: true, retryAfterS: 0, limit: Infinity, remaining: Infinity, policy: policy.name };
    const mainKey = `${policy.name}|${key}`;
    const main = this.check(mainKey, policy.limit, policy.windowMs, w, t);
    let burst: { ok: boolean; retryAfterS: number } = { ok: true, retryAfterS: 0 };
    const burstKey = `${policy.name}#b|${key}`;
    if (policy.burst && Number.isFinite(policy.burst.limit) && policy.burst.limit > 0) {
      burst = this.check(burstKey, policy.burst.limit, policy.burst.windowMs, w, t);
    }
    if (!main.ok || !burst.ok) {
      return { ok: false, retryAfterS: Math.max(main.retryAfterS, burst.retryAfterS), limit: policy.limit, remaining: 0, policy: policy.name };
    }
    this.buckets.get(mainKey)!.cur += w;
    if (policy.burst && this.buckets.has(burstKey)) this.buckets.get(burstKey)!.cur += w;
    this.sweep(t, policy.windowMs);
    return { ok: true, retryAfterS: 0, limit: policy.limit, remaining: main.remaining, policy: policy.name };
  }

  /** Current weighted count (for tests and the admin page). */
  peek(key: string, policy: LimitPolicy): number {
    const b = this.buckets.get(`${policy.name}|${key}`);
    if (!b) return 0;
    return this.effective(`${policy.name}|${key}`, policy.windowMs, this.now()).count;
  }

  get size(): number {
    return this.buckets.size;
  }

  /** Bounded memory: past `maxKeys`, drop buckets idle for two windows (then the oldest, if still over). */
  private sweep(t: number, windowMs: number) {
    if (this.buckets.size <= this.maxKeys) return;
    for (const [k, b] of this.buckets) if (t - b.start >= 2 * Math.max(windowMs, 60_000)) this.buckets.delete(k);
    if (this.buckets.size > this.maxKeys) {
      const drop = this.buckets.size - Math.floor(this.maxKeys * 0.9);
      let i = 0;
      for (const k of this.buckets.keys()) {
        if (i++ >= drop) break;
        this.buckets.delete(k);
      }
    }
  }
}

declare global {
  var __vpSecurityLimiter: SlidingWindowLimiter | undefined;
}

/** Process-wide limiter shared by the proxy and the route handlers. */
export function sharedLimiter(): SlidingWindowLimiter {
  globalThis.__vpSecurityLimiter ??= new SlidingWindowLimiter();
  return globalThis.__vpSecurityLimiter;
}

/**
 * Test environments may raise limits (E2E signs in many times from one IP). Same env var as lib/rate-limit.ts.
 * Never set this in production.
 */
export function limitMultiplier(): number {
  return Math.max(1, Number(process.env.RATE_LIMIT_MULTIPLIER ?? 1) || 1);
}

/** Scales a policy by RATE_LIMIT_MULTIPLIER. */
export function scaled(p: LimitPolicy, m = limitMultiplier()): LimitPolicy {
  if (m === 1) return p;
  return { ...p, limit: p.limit * m, burst: p.burst ? { ...p.burst, limit: p.burst.limit * m } : undefined };
}
