import { keyedHash } from "../crypto";
import { ipKey, processSignature } from "./ip";
import { SlidingWindowLimiter, type LimitPolicy } from "./limiter";

/**
 * Session validation for the proxy (owner decision 2026-11-24: anti-scraping applies to visitors who are NOT signed
 * in). A request is "signed in" only when its `vp_session` cookie matches a live row in `sessions` for an active user,
 * the same check lib/auth.ts getCurrentUser() makes. A forged, expired or revoked cookie is treated as anonymous.
 *
 * Cost control (the proxy must stay cheap):
 *  - a cookie that does not look like a token (randomToken(32) = 43 base64url chars) is rejected without a query;
 *  - results are cached per token hash for 60 s (so sign-out takes up to a minute to lose the exemption);
 *  - concurrent checks of the same token share one query;
 *  - cache misses are budgeted per IP (30/min) and globally (50 queries in flight), so random cookies cannot turn the
 *    proxy into a database load generator: past the budget the request is simply treated as anonymous;
 *  - the query has a 750 ms timeout; an error or timeout means anonymous (cached for 5 s, never "valid").
 *
 * The proxy forwards the result to route handlers in `x-vp-session` (HMAC-signed with the per-process key in ip.ts,
 * bound to the request id), so lib/security/enforce.ts can tell a signed-in request apart without another query.
 */

export const SESSION_COOKIE_NAME = "vp_session";
export const SESSION_MARKER_HEADER = "x-vp-session";

export type SessionCheck = { valid: boolean; role?: string; userId?: number; cached?: boolean; reason?: string };
export type SessionLookup = (tokenHash: string) => Promise<{ id: number; role: string } | null>;

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{32,128}$/;
const VALID_TTL_MS = 60_000;
const INVALID_TTL_MS = 60_000;
const ERROR_TTL_MS = 5_000;
const MAX_CACHE = 20_000;
const MAX_INFLIGHT = 50;
const MISS_POLICY: LimitPolicy = { name: "session_check", limit: 30, windowMs: 60_000 };

type CacheEntry = { r: SessionCheck; until: number };
type SessionState = { cache: Map<string, CacheEntry>; inflight: Map<string, Promise<SessionCheck>>; limiter: SlidingWindowLimiter };

declare global {
  var __vpSessionCheck: SessionState | undefined;
}

function state(): SessionState {
  globalThis.__vpSessionCheck ??= { cache: new Map(), inflight: new Map(), limiter: new SlidingWindowLimiter() };
  return globalThis.__vpSessionCheck;
}

/** Same query as getCurrentUser(): live session row + active user. */
export const dbSessionLookup: SessionLookup = async (tokenHash) => {
  const { query } = await import("../db");
  const rows = await query<{ id: number; role: string }>(
    `SELECT u.id, u.role FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP() AND u.is_active = 1 LIMIT 1`,
    [tokenHash],
  );
  return rows[0] ? { id: Number(rows[0].id), role: String(rows[0].role) } : null;
};

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("session check timeout")), ms);
    (t as { unref?: () => void }).unref?.();
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

function remember(key: string, r: SessionCheck, ttl: number, now: number): void {
  const c = state().cache;
  c.set(key, { r, until: now + ttl });
  if (c.size > MAX_CACHE) {
    for (const [k, v] of c) if (v.until <= now) c.delete(k);
    if (c.size > MAX_CACHE) {
      let drop = c.size - Math.floor(MAX_CACHE * 0.9);
      for (const k of c.keys()) {
        if (drop-- <= 0) break;
        c.delete(k);
      }
    }
  }
}

/**
 * Validates a `vp_session` cookie value. Never throws. `ip` is used only for the cache-miss budget.
 */
export async function validateSession(
  token: string | null | undefined,
  ip: string,
  deps: { lookup?: SessionLookup; now?: () => number; timeoutMs?: number; secret?: string } = {},
): Promise<SessionCheck> {
  try {
    if (!token) return { valid: false, reason: "no cookie" };
    if (!TOKEN_SHAPE.test(token)) return { valid: false, reason: "malformed" };
    const secret = deps.secret ?? process.env.AUTH_SECRET;
    if (!secret) return { valid: false, reason: "no secret" };
    const now = (deps.now ?? Date.now)();
    const key = keyedHash(token, secret);
    const s = state();
    const hit = s.cache.get(key);
    if (hit && hit.until > now) return { ...hit.r, cached: true };
    const pending = s.inflight.get(key);
    if (pending) return pending;
    if (s.inflight.size >= MAX_INFLIGHT) return { valid: false, reason: "busy" };
    if (!s.limiter.consume(ipKey(ip || "unknown"), MISS_POLICY).ok) return { valid: false, reason: "check budget" };
    const lookup = deps.lookup ?? dbSessionLookup;
    const p = (async (): Promise<SessionCheck> => {
      try {
        const row = await withTimeout(lookup(key), deps.timeoutMs ?? 750);
        const r: SessionCheck = row ? { valid: true, role: row.role, userId: row.id } : { valid: false, reason: "unknown session" };
        remember(key, r, r.valid ? VALID_TTL_MS : INVALID_TTL_MS, (deps.now ?? Date.now)());
        return r;
      } catch {
        const r: SessionCheck = { valid: false, reason: "lookup failed" };
        remember(key, r, ERROR_TTL_MS, (deps.now ?? Date.now)());
        return r;
      } finally {
        s.inflight.delete(key);
      }
    })();
    s.inflight.set(key, p);
    return p;
  } catch {
    return { valid: false, reason: "error" };
  }
}

/** Drops a cached result (call after sign-out / revocation to end the exemption at once). */
export function forgetSession(tokenHash: string): void {
  state().cache.delete(tokenHash);
}

/** Value of the `x-vp-session` request header for a validated request: bound to its request id. */
export function sessionMarker(requestId: string): string {
  return processSignature(`session:${requestId}`);
}

/** True when the proxy marked this request as carrying a validated session. Forged markers fail the HMAC. */
export function hasSessionMarker(h: Headers): boolean {
  const v = h.get(SESSION_MARKER_HEADER);
  const id = h.get("x-vp-request-id");
  if (!v || !id) return false;
  const want = sessionMarker(id);
  if (v.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < v.length; i++) diff |= v.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

/** Test helper. */
export function resetSessionCacheForTests(): void {
  globalThis.__vpSessionCheck = undefined;
}
