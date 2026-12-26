import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getCurrentUser, hasRole } from "@/lib/auth";
import { query } from "@/lib/db";
import { env, isSmtpConfigured } from "@/lib/env";

export const dynamic = "force-dynamic";

/** Constant-time check of `Authorization: Bearer <HEALTH_TOKEN>` (tokens under 24 characters are ignored). */
function hasHealthToken(req: Request): boolean {
  const want = process.env.HEALTH_TOKEN ?? "";
  if (want.length < 24) return false;
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!got) return false;
  const a = createHash("sha256").update(got).digest();
  const b = createHash("sha256").update(want).digest();
  return timingSafeEqual(a, b);
}

/**
 * Liveness + configuration check (owner decision 13).
 *  - Anonymous callers get only `{status}` ("ok" 200 / "degraded" 503): enough for uptime monitors and the E2E
 *    webServer probe, nothing about the stack.
 *  - Admins (session) or callers with `Authorization: Bearer $HEALTH_TOKEN` also get `checks`: which integrations
 *    are configured (never their values), database reachability and the applied migration count.
 */
export async function GET(req: Request) {
  const checks: Record<string, string> = {};
  try {
    const e = env();
    checks.env = "ok";
    checks.smtp = isSmtpConfigured(e) ? "configured" : "not_configured";
    checks.ai = e.ANTHROPIC_API_KEY ? "configured" : "not_configured";
  } catch {
    checks.env = "invalid";
  }
  try {
    const [m] = await query<{ n: number }>("SELECT COUNT(*) AS n FROM schema_migrations");
    checks.database = "ok";
    checks.migrations = String(m?.n ?? 0);
  } catch {
    checks.database = "unreachable";
  }
  const healthy = checks.env === "ok" && checks.database === "ok";
  const status = healthy ? "ok" : "degraded";
  let detailed = hasHealthToken(req);
  if (!detailed && checks.database === "ok") {
    try {
      detailed = hasRole(await getCurrentUser(), "admin");
    } catch {
      detailed = false;
    }
  }
  return NextResponse.json(detailed ? { status, checks } : { status }, {
    status: healthy ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
