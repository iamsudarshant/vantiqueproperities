import { keyedHash } from "../crypto";
import { ipPrefix, normalizeIp } from "./ip";

/**
 * Structured security events (table security_events, migration 033).
 *
 * Writes are buffered and flushed in batches (every 2 s or 50 events), never one INSERT per request, and the same
 * (event, ip, route) is recorded at most once per minute: repeats are counted into the next row's
 * `detail.suppressed`. That keeps a flood from turning the log itself into a denial of service. A failed flush
 * drops the batch with one console warning (fail-open; the request path never waits on the log).
 *
 * Privacy: no raw IP is stored (ip_hash = sha256(AUTH_SECRET:ip), ip_prefix = /24 or /48). Detail keys that look
 * like secrets or personal data are redacted; every string is stripped of control characters and truncated, so log
 * values cannot inject lines, HTML or SQL (inserts are parameterised as well).
 */

export type SecurityCategory = "auth" | "rate_limit" | "authz" | "bot" | "block" | "export" | "admin" | "system";
export type SecuritySeverity = "info" | "low" | "medium" | "high" | "critical";

export const CATEGORIES: readonly SecurityCategory[] = ["auth", "rate_limit", "authz", "bot", "block", "export", "admin", "system"];
export const SEVERITIES: readonly SecuritySeverity[] = ["info", "low", "medium", "high", "critical"];

export type SecurityEventInput = {
  category: SecurityCategory;
  severity?: SecuritySeverity;
  /** Dotted name, e.g. "auth.mpin_failure", "rate_limit.page", "block.auto". */
  event: string;
  ip?: string | null;
  userId?: number | null;
  route?: string | null;
  ua?: string | null;
  detail?: Record<string, unknown> | null;
  requestId?: string | null;
  /** Bypass the once-per-minute de-duplication (admin actions, exports). */
  always?: boolean;
};

type Row = [string, SecurityCategory, SecuritySeverity, string, string | null, string | null, number | null, string | null, string | null, string | null, string | null];

const REDACT_KEY = /pass|pin|otp|code|token|secret|cookie|authorization|session|email|phone|mobile|card/i;
// Control characters (C0, DEL, C1) and the Unicode line/paragraph separators.
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** Strips control characters (CR/LF log injection) and truncates. */
export function sanitizeLogString(v: unknown, max = 300): string {
  return String(v ?? "").replace(CONTROL, " ").slice(0, max);
}

/** Redacts secret-looking keys, sanitises strings, bounds depth/size. Returns a JSON-safe value. */
export function sanitizeDetail(v: unknown, depth = 0): unknown {
  if (v == null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return sanitizeLogString(v, 500);
  if (depth >= 3) return "[…]";
  if (Array.isArray(v)) return v.slice(0, 20).map((x) => sanitizeDetail(x, depth + 1));
  if (typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 30)) {
      const key = sanitizeLogString(k, 60);
      out[key] = REDACT_KEY.test(key) && key !== "ip_hash" ? "[redacted]" : sanitizeDetail(x, depth + 1);
    }
    return out;
  }
  return sanitizeLogString(v, 100);
}

export function hashIp(ip: string | null | undefined): string | null {
  const a = normalizeIp(ip ?? null);
  const secret = process.env.AUTH_SECRET;
  return a && secret ? keyedHash(a, secret) : null;
}

/** "2026-11-23 10:15:00" (UTC, matching the pool's time zone and DATETIME columns). */
function utcNow(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

type EventState = {
  queue: Row[];
  seen: Map<string, { at: number; suppressed: number }>;
  timer: ReturnType<typeof setTimeout> | null;
  dropped: number;
  warnedAt: number;
};

declare global {
  var __vpSecurityEvents: EventState | undefined;
}

function state(): EventState {
  globalThis.__vpSecurityEvents ??= { queue: [], seen: new Map(), timer: null, dropped: 0, warnedAt: 0 };
  return globalThis.__vpSecurityEvents;
}

const DEDUPE_MS = 60_000;
const MAX_QUEUE = 1000;
const BATCH = 50;

/** Builds the row (exported for tests). Returns null when de-duplicated. */
export function buildEventRow(e: SecurityEventInput, now = Date.now()): Row | null {
  const s = state();
  const ipHash = hashIp(e.ip);
  const route = e.route ? sanitizeLogString(e.route, 300) : null;
  const event = sanitizeLogString(e.event, 80).replace(/[^\w.:-]/g, "_");
  let suppressed = 0;
  if (!e.always) {
    const key = `${event}|${ipHash ?? "-"}|${route ?? "-"}|${e.userId ?? "-"}`;
    const prev = s.seen.get(key);
    if (prev && now - prev.at < DEDUPE_MS) {
      prev.suppressed++;
      return null;
    }
    suppressed = prev?.suppressed ?? 0;
    s.seen.set(key, { at: now, suppressed: 0 });
    if (s.seen.size > 20_000) for (const [k, v] of s.seen) if (now - v.at >= DEDUPE_MS) s.seen.delete(k);
  }
  const detail = sanitizeDetail({ ...(e.detail ?? {}), ...(suppressed ? { suppressed } : {}) }) as Record<string, unknown>;
  return [
    utcNow(),
    CATEGORIES.includes(e.category) ? e.category : "system",
    e.severity && SEVERITIES.includes(e.severity) ? e.severity : "info",
    event,
    ipHash,
    e.ip ? ipPrefix(e.ip) : null,
    e.userId != null && Number.isInteger(e.userId) ? e.userId : null,
    route,
    e.ua ? sanitizeLogString(e.ua, 300) : null,
    Object.keys(detail).length ? JSON.stringify(detail) : null,
    e.requestId ? sanitizeLogString(e.requestId, 40) : null,
  ];
}

/** Queues a security event. Never throws, never awaits the database. */
export function logSecurityEvent(e: SecurityEventInput): void {
  try {
    const row = buildEventRow(e);
    if (!row) return;
    const s = state();
    if (s.queue.length >= MAX_QUEUE) {
      s.queue.shift();
      s.dropped++;
    }
    s.queue.push(row);
    if (s.queue.length >= BATCH) void flushSecurityEvents();
    else if (!s.timer) {
      s.timer = setTimeout(() => void flushSecurityEvents(), 2000);
      (s.timer as { unref?: () => void }).unref?.();
    }
  } catch {
    // logging must never break a request
  }
}

/** Writes queued events (one multi-row INSERT per batch). Safe to call concurrently. */
export async function flushSecurityEvents(): Promise<number> {
  const s = state();
  if (s.timer) {
    clearTimeout(s.timer);
    s.timer = null;
  }
  let written = 0;
  while (s.queue.length) {
    const batch = s.queue.splice(0, BATCH);
    try {
      const { execute } = await import("../db");
      await execute(
        `INSERT INTO security_events (created_at, category, severity, event, ip_hash, ip_prefix, user_id, route, ua, detail_json, request_id)
         VALUES ${batch.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
        batch.flat(),
      );
      written += batch.length;
    } catch (err) {
      s.dropped += batch.length;
      if (Date.now() - s.warnedAt > 60_000) {
        s.warnedAt = Date.now();
        console.warn(`[security] could not write ${batch.length} security event(s): ${err instanceof Error ? err.message : String(err)}`);
      }
      break;
    }
  }
  return written;
}

/** Counters for the admin page's service-health card. */
export function eventQueueStats(): { queued: number; dropped: number } {
  const s = state();
  return { queued: s.queue.length, dropped: s.dropped };
}

/** Test helper: clears the in-memory queue and de-duplication state. */
export function resetEventStateForTests(): void {
  const s = state();
  if (s.timer) clearTimeout(s.timer);
  globalThis.__vpSecurityEvents = undefined;
}
