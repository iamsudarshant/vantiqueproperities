/**
 * Error tracking (2026-12-27). Unhandled server errors (instrumentation.ts onRequestError, withApiErrors) and
 * browser errors (POST /api/client-errors) are grouped by fingerprint in app_errors (migration 004) and listed in
 * Admin -> Errors. Every error is also written to stdout as one JSON line, so it shows in the Coolify logs.
 * Recording never throws: a failure to record (database down) only logs.
 */
import { createHash } from "node:crypto";

export type ErrorReport = {
  source: "server" | "client";
  message: string;
  stack?: string | null;
  path?: string | null;
  digest?: string | null;
  userAgent?: string | null;
};

/** Per-process ceiling, so an error loop cannot flood the database: at most this many writes per minute. */
const MAX_PER_MINUTE = 60;
let windowStart = 0;
let windowCount = 0;

const clip = (s: string | null | undefined, n: number) => (s ? s.slice(0, n) : null);

/** Messages differ in ids, numbers and quoted values: group them by shape. */
export function normaliseMessage(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/"[^"]{0,200}"|'[^']{0,200}'/g, "<str>")
    .replace(/\d+/g, "<n>")
    .slice(0, 300);
}

/** First stack frame that points into our own code (not node_modules or node: internals). */
export function topFrame(stack: string | null | undefined): string {
  for (const line of (stack ?? "").split("\n").slice(1)) {
    const l = line.trim();
    if (l.startsWith("at ") && !l.includes("node_modules") && !l.includes("node:")) return l.replace(/:\d+:\d+\)?$/, "");
  }
  return "";
}

export function fingerprint(r: Pick<ErrorReport, "source" | "message" | "stack">): string {
  return createHash("sha256").update(`${r.source}|${normaliseMessage(r.message)}|${topFrame(r.stack)}`).digest("hex").slice(0, 64);
}

export async function recordError(r: ErrorReport): Promise<void> {
  const message = clip(r.message || "Unknown error", 1000)!;
  console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), source: r.source, path: r.path ?? null, digest: r.digest ?? null, message, stack: clip(r.stack, 2000) }));
  const now = Date.now();
  if (now - windowStart > 60_000) {
    windowStart = now;
    windowCount = 0;
  }
  if (++windowCount > MAX_PER_MINUTE) return;
  try {
    const { execute } = await import("@/lib/db");
    await execute(
      `INSERT INTO app_errors (fingerprint, source, message, stack, path, digest, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (fingerprint) DO UPDATE SET occurrences = app_errors.occurrences + 1, last_seen = utc_timestamp(),
         resolved_at = NULL, message = EXCLUDED.message, stack = COALESCE(EXCLUDED.stack, app_errors.stack),
         path = EXCLUDED.path, digest = EXCLUDED.digest, user_agent = EXCLUDED.user_agent`,
      [fingerprint(r), r.source, message, clip(r.stack, 8000), clip(r.path, 500), clip(r.digest, 100), clip(r.userAgent, 300)],
    );
  } catch (e) {
    console.error("[errors] could not record error:", e instanceof Error ? e.message : e);
  }
}
