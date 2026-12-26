import { createHash } from "node:crypto";
import { ipKey } from "./ip";
import type { LimitPolicy, LimitResult, SlidingWindowLimiter } from "./limiter";

/**
 * Per-visitor limits that survive carrier-grade NAT (2026-11-25).
 *
 * Most Indian mobile users reach the site through a carrier-NAT IPv4 address shared by many phones (Jio, Airtel,
 * Vi). Keyed per address alone, one heavy browser, or simply a busy evening, used up every limit for everyone behind
 * that address. Now every policy is counted twice:
 *  - per visitor: address (IPv6: its /64) + a hash of the User-Agent, at the policy's own limit;
 *  - per address: all browsers together, at `addressFactor` × the limit (default 10), so a scraper that rotates its
 *    User-Agent from one address is still stopped.
 * Both must pass. No User-Agent text is stored: only a 12-character hash, inside the in-memory limiter key.
 */
export const ADDRESS_FACTOR = 10;

export function browserKey(ua: string | null | undefined): string {
  return createHash("sha256").update(ua?.trim() || "-").digest("base64url").slice(0, 12);
}

export function consumeVisitor(
  limiter: SlidingWindowLimiter,
  ip: string,
  ua: string | null | undefined,
  policy: LimitPolicy,
  weight = 1,
  addressFactor = ADDRESS_FACTOR,
): LimitResult {
  const net = ipKey(ip);
  const visitor = limiter.consume(`${net}|${browserKey(ua)}`, policy, weight);
  if (!visitor.ok) return visitor;
  const ceiling: LimitPolicy = {
    ...policy,
    name: `${policy.name}@addr`,
    limit: policy.limit * addressFactor,
    burst: policy.burst ? { ...policy.burst, limit: policy.burst.limit * addressFactor } : undefined,
  };
  return limiter.consume(net, ceiling, weight);
}
