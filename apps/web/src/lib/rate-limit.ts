import "server-only";
import { headers } from "next/headers";
import { noteSignal } from "./security/enforce";
import { logSecurityEvent } from "./security/events";
import { clientIpFromHeaders, ipKey } from "./security/ip";
import { hasSessionMarker } from "./security/session";
import { ADDRESS_FACTOR, browserKey } from "./security/visitor-limit";

/** limitOrNull names keyed strictly per address (staff tools, paid / costly upstream calls). */
const PER_ADDRESS_ONLY = new Set(["crm-api", "geocode"]);

/**
 * Fixed-window in-memory rate limiter (per process). Adequate for a single Node instance;
 * swap for a shared store (MySQL/Redis) when running several instances.
 * The global per-IP gate (sliding window, block list, risk score) lives in src/proxy.ts + lib/security/.
 */
const buckets = new Map<string, { count: number; resetAt: number }>();

// Test environments may raise limits (E2E signs in many times from one IP). Never set this in production.
const MULTIPLIER = Math.max(1, Number(process.env.RATE_LIMIT_MULTIPLIER ?? 1) || 1);

export function hit(key: string, limitRaw: number, windowMs: number): { ok: boolean; retryAfterS: number } {
  const limit = limitRaw * MULTIPLIER;
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    if (buckets.size > 50_000) for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    return { ok: true, retryAfterS: 0 };
  }
  b.count++;
  return { ok: b.count <= limit, retryAfterS: Math.ceil((b.resetAt - now) / 1000) };
}

/**
 * Client IP (contract C5): the proxy-signed x-vp-client-ip, else X-Forwarded-For only under TRUSTED_PROXY rules
 * (lib/security/ip.ts). A client-supplied X-Forwarded-For can no longer pick its own bucket by prepending entries.
 */
export async function clientIp(): Promise<string> {
  return clientIpFromHeaders(await headers());
}

/** Rate-limit key of the client: its address (IPv4) or /64 (IPv6); see lib/security/ip.ts ipKey. */
export async function clientIpKey(): Promise<string> {
  return ipKey(await clientIp());
}

/** Convenience for route handlers: returns a 429 Response when limited, otherwise null. Violations are logged. */
export async function limitOrNull(name: string, limit: number, windowMs: number): Promise<Response | null> {
  const h = await headers();
  const ip = clientIpFromHeaders(h);
  // Public browsing routes: per visitor (address or IPv6 /64, plus browser) with a 10× ceiling per address, so phones
  // sharing a carrier-NAT address no longer share one limit (security/visitor-limit.ts). Staff / costly routes stay
  // strictly per address.
  const net = ipKey(ip);
  let r: { ok: boolean; retryAfterS: number };
  if (PER_ADDRESS_ONLY.has(name)) {
    r = hit(`${name}:${net}`, limit, windowMs);
  } else {
    const v = hit(`${name}:${net}|${browserKey(h.get("user-agent"))}`, limit, windowMs);
    r = v.ok ? hit(`${name}@addr:${net}`, limit * ADDRESS_FACTOR, windowMs) : v;
  }
  if (r.ok) return null;
  const ctx = { route: name, ua: h.get("user-agent"), requestId: h.get("x-vp-request-id"), validatedSession: hasSessionMarker(h) };
  logSecurityEvent({ category: "rate_limit", severity: "low", event: `rate_limit.${name}`, ip, ...ctx, detail: { limit: limit * MULTIPLIER, window_s: Math.round(windowMs / 1000) } });
  noteSignal(ip, { kind: "strike", policy: name }, ctx);
  return Response.json({ error: "Too many requests" }, { status: 429, headers: { "Retry-After": String(r.retryAfterS), "Cache-Control": "no-store" } });
}
