import "server-only";
import { attemptMpin, findMpinUser, MPIN_GENERIC_ERROR, parseIdentifier } from "../auth-mpin";
import type { Role } from "../auth";
import { writeAudit } from "../audit";
import { keyedHash, randomToken } from "../crypto";
import { execute, query } from "../db";
import { env } from "../env";
import { dummyVerify, isMpinFormat } from "../mpin";

/**
 * Offline app authentication (docs/OFFLINE_SYNC_API.md). Staff sign in with their MPIN and get a device token
 * ("vpo_" + 43 base64url chars), stored only as a keyed hash in offline_devices. Bearer auth, no cookies, 90 days
 * sliding expiry. Same MPIN lockouts as web sign-in; only active agent / editor / admin accounts.
 */
export const TOKEN_DAYS = 90;
const STAFF: readonly Role[] = ["agent", "editor", "admin"];

export type OfflineUser = { id: number; name: string; role: Role; email: string | null; phone: string | null; deviceId: number };

const hashToken = (t: string) => keyedHash(t, env().AUTH_SECRET);

export type LoginResult =
  | { ok: true; token: string; expiresAt: string; user: Omit<OfflineUser, "deviceId"> }
  | { ok: false; status: number; error: string; code?: string };

export async function offlineLogin(identifierRaw: string, pin: string, deviceName: string, ipHash: string | null): Promise<LoginResult> {
  const kind = identifierRaw.includes("@") ? "email" : "phone";
  const identifier = parseIdentifier(kind, identifierRaw);
  const user = identifier && isMpinFormat(pin) ? await findMpinUser(kind, identifier) : null;
  if (!user || !user.mpin_hash || !user.is_active || !STAFF.includes(user.role)) {
    await dummyVerify();
    return { ok: false, status: 401, error: MPIN_GENERIC_ERROR };
  }
  const r = await attemptMpin(user, pin, ipHash);
  if (r !== "ok") return { ok: false, status: r === "locked" ? 429 : 401, error: MPIN_GENERIC_ERROR };
  if (Number(user.must_change_mpin) === 1) {
    return { ok: false, status: 403, code: "mpin_change_required", error: "Set your own MPIN on the website first (you signed in with a temporary one), then sign in here." };
  }
  const token = `vpo_${randomToken(32)}`;
  await execute(
    "INSERT INTO offline_devices (user_id, token_hash, device_name, last_used_at, expires_at) VALUES (?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP() + INTERVAL ? DAY)",
    [user.id, hashToken(token), deviceName.trim().slice(0, 120) || null, TOKEN_DAYS],
  );
  await execute("UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?", [user.id]);
  await writeAudit(null, user.id, "offline.login", "user", user.id, { after: { device: deviceName.slice(0, 120) } });
  const [u] = await query<{ full_name: string | null; email: string | null; phone: string | null }>("SELECT full_name, email, phone FROM users WHERE id = ?", [user.id]);
  return {
    ok: true, token, expiresAt: new Date(Date.now() + TOKEN_DAYS * 86400_000).toISOString(),
    user: { id: user.id, name: u?.full_name ?? u?.email ?? u?.phone ?? `User #${user.id}`, role: user.role, email: u?.email ?? null, phone: u?.phone ?? null },
  };
}

export function bearer(req: Request): string | null {
  const m = /^Bearer\s+(vpo_[A-Za-z0-9_-]{32,80})$/.exec(req.headers.get("authorization") ?? "");
  return m ? m[1] : null;
}

/** The signed-in staff member for this request, or null (expired, revoked, disabled or not staff). Slides the expiry. */
export async function offlineUser(req: Request): Promise<OfflineUser | null> {
  const token = bearer(req);
  if (!token) return null;
  const rows = await query<{ did: number; id: number; role: Role; full_name: string | null; email: string | null; phone: string | null }>(
    `SELECT d.id did, u.id, u.role, u.full_name, u.email, u.phone FROM offline_devices d JOIN users u ON u.id = d.user_id
      WHERE d.token_hash = ? AND d.revoked_at IS NULL AND d.expires_at > UTC_TIMESTAMP() AND u.is_active = 1`,
    [hashToken(token)],
  );
  const r = rows[0];
  if (!r || !STAFF.includes(r.role)) return null;
  await execute(
    "UPDATE offline_devices SET last_used_at = UTC_TIMESTAMP(), expires_at = UTC_TIMESTAMP() + INTERVAL ? DAY WHERE id = ? AND (last_used_at IS NULL OR last_used_at < UTC_TIMESTAMP() - INTERVAL 10 MINUTE)",
    [TOKEN_DAYS, r.did],
  );
  return { id: Number(r.id), role: r.role, name: r.full_name ?? r.email ?? r.phone ?? `User #${r.id}`, email: r.email, phone: r.phone, deviceId: Number(r.did) };
}

export async function revokeDevice(deviceId: number, actorId: number): Promise<void> {
  await execute("UPDATE offline_devices SET revoked_at = UTC_TIMESTAMP() WHERE id = ? AND revoked_at IS NULL", [deviceId]);
  await writeAudit(null, actorId, "offline.revoke", "offline_device", deviceId);
}

/* ------------------------------------------------------------------ CORS for the Capacitor app */

const DEFAULT_ORIGINS = ["https://localhost", "capacitor://localhost", "http://localhost"];

export function allowedOrigin(origin: string | null): string | null {
  if (!origin) return null;
  const extra = (process.env.OFFLINE_APP_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return [...DEFAULT_ORIGINS, ...extra].includes(origin) ? origin : null;
}

export function corsHeaders(req: Request): Record<string, string> {
  const o = allowedOrigin(req.headers.get("origin"));
  return o
    ? { "Access-Control-Allow-Origin": o, Vary: "Origin", "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS", "Access-Control-Max-Age": "600" }
    : { Vary: "Origin" };
}

export function json(req: Request, body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...corsHeaders(req), "Cache-Control": "no-store", ...extra } });
}

export function preflight(req: Request): Response {
  return new Response(null, { status: 204, headers: corsHeaders(req) });
}

/** Runs `fn` for a signed-in staff member, or answers 401. Errors become 400 (message) or 500. */
export async function withOfflineUser(req: Request, fn: (u: OfflineUser) => Promise<Response>): Promise<Response> {
  let u: OfflineUser | null;
  try {
    u = await offlineUser(req);
  } catch {
    return json(req, { error: "The server is busy. Try again shortly." }, 503);
  }
  if (!u) return json(req, { error: "Please sign in again." }, 401);
  try {
    return await fn(u);
  } catch (e) {
    console.error("[offline]", e instanceof Error ? e.message : e);
    return json(req, { error: "Something went wrong on the server." }, 500);
  }
}
