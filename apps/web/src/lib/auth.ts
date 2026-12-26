import "server-only";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import type { ResultSetHeader, RowDataPacket } from "@/lib/pg-compat";
import { execute, pool, query } from "./db";
import { adminEmails, env } from "./env";
import { keyedHash, otpCode, randomToken, safeEqualHex } from "./crypto";
import { sendMail } from "./mail";
import { clientIpFromHeaders, UNKNOWN_IP } from "./security/ip";
import { logRequestEvent, noteAuthFailure } from "./security/request";
import { forgetSession } from "./security/session";
import { clearEditUnlock, grantEditUnlock } from "./edit-unlock";

export const SESSION_COOKIE = "vp_session";
const SESSION_DAYS = 30;
const OTP_MINUTES = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_MAX_PER_HOUR = 5;

export type Role = "user" | "agent" | "editor" | "admin";
/**
 * `email` or `phone` may be null (phone-only MPIN accounts); `label` is always set (email, else the phone number),
 * use it wherever an account needs to be shown.
 */
export type SessionUser = {
  id: number;
  email: string | null;
  phone: string | null;
  label: string;
  fullName: string | null;
  role: Role;
  mustChangeMpin: boolean;
};

const ROLE_RANK: Record<Role, number> = { user: 0, agent: 1, editor: 2, admin: 3 };

export function hasRole(user: SessionUser | null, min: Role): boolean {
  return !!user && ROLE_RANK[user.role] >= ROLE_RANK[min];
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Keyed hash of the client IP (contract C5: resolved by lib/security/ip.ts, never a raw client-sent XFF). */
export async function clientIpHash(): Promise<string | null> {
  const ip = clientIpFromHeaders(await headers());
  return ip && ip !== UNKNOWN_IP ? keyedHash(ip, env().AUTH_SECRET) : null;
}

/** Step 1: email a one-time code. Always resolves with a generic result (no account enumeration). */
export async function requestLoginCode(rawEmail: string): Promise<{ ok: boolean; error?: string }> {
  const email = normalizeEmail(rawEmail);
  // Staff-only sign-in (owner decision 2026-12-16): codes go only to active staff accounts and ADMIN_EMAILS. Others
  // get the same "check your email" answer, so the form does not reveal who is on the team.
  if (!(await isStaffEmail(email))) {
    await logRequestEvent({ category: "auth", severity: "low", event: "auth.otp_not_staff", detail: {} });
    return { ok: true };
  }
  const code = otpCode();
  const ipHash = await clientIpHash();
  // Count-and-insert under a per-email named lock, so concurrent requests cannot exceed OTP_MAX_PER_HOUR.
  const conn = await pool().getConnection();
  let inserted = false;
  try {
    const lockName = `vp_otp_req:${keyedHash(email, env().AUTH_SECRET).slice(0, 48)}`;
    const [[lock]] = await conn.query<RowDataPacket[]>("SELECT GET_LOCK(?, 5) AS got", [lockName]);
    if (Number(lock?.got) !== 1) return { ok: false, error: "Too many codes requested. Please try again in an hour." };
    try {
      const [res] = await conn.query<ResultSetHeader>(
        `INSERT INTO auth_otps (email, code_hash, expires_at, ip_hash)
         SELECT ?, ?, UTC_TIMESTAMP() + INTERVAL ? MINUTE, ? FROM DUAL
          WHERE (SELECT COUNT(*) FROM auth_otps WHERE email = ? AND created_at > (UTC_TIMESTAMP() - INTERVAL 1 HOUR)) < ?`,
        [email, keyedHash(code, env().AUTH_SECRET), OTP_MINUTES, ipHash, email, OTP_MAX_PER_HOUR],
      );
      inserted = res.affectedRows === 1;
    } finally {
      await conn.query("SELECT RELEASE_LOCK(?)", [lockName]).catch(() => {});
    }
  } finally {
    conn.release();
  }
  if (!inserted) {
    await logRequestEvent({ category: "auth", severity: "low", event: "auth.otp_cap_reached", detail: { per_hour: OTP_MAX_PER_HOUR } });
    return { ok: false, error: "Too many codes requested. Please try again in an hour." };
  }
  const res = await sendMail(
    email,
    "Your Vantique Properties sign-in code",
    `Your sign-in code is ${code}\n\nIt expires in ${OTP_MINUTES} minutes. If you did not request it, ignore this email.`,
  );
  if (!res.sent) return { ok: false, error: "Email is not configured on this server yet. Please contact the administrator." };
  return { ok: true };
}

/** True for ADMIN_EMAILS and active agent / editor / admin accounts. */
async function isStaffEmail(email: string): Promise<boolean> {
  if (adminEmails().has(email)) return true;
  const [u] = await query<{ n: number }>("SELECT COUNT(*) n FROM users WHERE email = ? AND is_active = 1 AND role IN ('agent','editor','admin')", [email]);
  return Number(u?.n) > 0;
}

/** Step 2: verify the code and start a session (staff accounts only; ADMIN_EMAILS are created as admins). */
export async function verifyLoginCode(rawEmail: string, code: string): Promise<{ ok: boolean; error?: string }> {
  const email = normalizeEmail(rawEmail);
  const secret = env().AUTH_SECRET;
  const rows = await query<{ id: number; code_hash: string }>(
    `SELECT id, code_hash FROM auth_otps
      WHERE email = ? AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP()
      ORDER BY id DESC LIMIT 1`,
    [email],
  );
  const otp = rows[0];
  const invalid = { ok: false, error: "That code is invalid or has expired." };
  if (!otp) {
    await noteAuthFailure("auth.otp_failure", { reason: "no_active_code" });
    return invalid;
  }

  // Reserve an attempt atomically BEFORE comparing: a single conditional UPDATE, so N concurrent guesses can never
  // get more than OTP_MAX_ATTEMPTS comparisons in total (the old read-check-then-increment let them all through).
  const reserved = await execute(
    "UPDATE auth_otps SET attempts = attempts + 1 WHERE id = ? AND attempts < ? AND consumed_at IS NULL AND expires_at > UTC_TIMESTAMP()",
    [otp.id, OTP_MAX_ATTEMPTS],
  );
  if (reserved.affectedRows !== 1) {
    await noteAuthFailure("auth.otp_failure", { reason: "attempts_exhausted" });
    return invalid;
  }
  if (!safeEqualHex(otp.code_hash, keyedHash(code.trim(), secret))) {
    await noteAuthFailure("auth.otp_failure", { reason: "wrong_code" });
    return invalid;
  }
  // Consume exactly once (two concurrent correct submissions cannot both start a session).
  const consumed = await execute("UPDATE auth_otps SET consumed_at = UTC_TIMESTAMP() WHERE id = ? AND consumed_at IS NULL", [otp.id]);
  if (consumed.affectedRows !== 1) return invalid;

  // Staff only: ADMIN_EMAILS are created as admins on first sign-in; any other email must already be an active
  // agent / editor / admin account (added under Admin → Users). Buyer accounts are never created.
  if (adminEmails().has(email)) {
    await execute(
      `INSERT INTO users (email, role, last_login_at) VALUES (?, 'admin', UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE last_login_at = UTC_TIMESTAMP(), role = 'admin'`,
      [email],
    );
  } else {
    await execute("UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE email = ? AND role IN ('agent','editor','admin')", [email]);
  }
  const [user] = await query<{ id: number; is_active: number; role: Role }>("SELECT id, is_active, role FROM users WHERE email = ?", [email]);
  if (!user || user.role === "user") {
    await noteAuthFailure("auth.otp_failure", { reason: "not_staff" }, user ? Number(user.id) : null);
    return invalid;
  }
  if (!user.is_active) {
    await noteAuthFailure("auth.login_disabled_account", {}, user ? Number(user.id) : null);
    return { ok: false, error: "This account is disabled." };
  }

  await createSession(Number(user.id));
  await logRequestEvent({ category: "auth", severity: "info", event: "auth.login_success", userId: Number(user.id), detail: { method: "email_code" }, always: true });
  return { ok: true };
}

/** Starts a session for `userId` (shared by the email-code and MPIN flows): random token in an httpOnly cookie, keyed hash in the DB. */
export async function createSession(userId: number): Promise<void> {
  const secret = env().AUTH_SECRET;
  const token = randomToken();
  const h = await headers();
  await execute(
    "INSERT INTO sessions (user_id, token_hash, expires_at, user_agent, ip_hash) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL ? DAY, ?, ?)",
    [userId, keyedHash(token, secret), SESSION_DAYS, h.get("user-agent")?.slice(0, 300) ?? null, await clientIpHash()],
  );
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: env().NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 3600,
  });  // A fresh sign-in counts as an MPIN confirmation for website editing (lib/edit-unlock).
  await grantEditUnlock(keyedHash(token, secret), userId);
}

/** Keyed hash of the current request's session token (to keep this session when revoking the others). */
export async function currentSessionHash(): Promise<string | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  return token ? keyedHash(token, env().AUTH_SECRET) : null;
}

/** Signs the user out everywhere except (optionally) the session with `keepTokenHash`. */
export async function revokeSessions(userId: number, keepTokenHash: string | null = null): Promise<void> {
  // End the proxy's anti-scraping exemption for those tokens now, not when its 60 s cache expires. Other processes
  // (multi-instance deployments) keep a cached result for up to 60 s (docs/SECURITY.md).
  const doomed = await query<{ token_hash: string }>(
    "SELECT token_hash FROM sessions WHERE user_id = ? AND (? IS NULL OR token_hash <> ?)", [userId, keepTokenHash, keepTokenHash],
  ).catch(() => []);
  for (const r of doomed) forgetSession(r.token_hash);
  await execute("DELETE FROM sessions WHERE user_id = ? AND (? IS NULL OR token_hash <> ?)", [userId, keepTokenHash, keepTokenHash]);
}

/**
 * The signed-in user, or null. Wrapped in React `cache()` so a page, its layout and its components share one
 * session lookup per request (signature unchanged).
 */
export const getCurrentUser = cache(async function getCurrentUser(): Promise<SessionUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = await query<{ id: number; email: string | null; phone: string | null; full_name: string | null; role: Role; must_change_mpin: number }>(
    `SELECT u.id, u.email, u.phone, u.full_name, u.role, u.must_change_mpin
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > UTC_TIMESTAMP() AND u.is_active = 1 AND u.role <> 'user'`, // staff-only sign-in (2026-12-16)
    [keyedHash(token, env().AUTH_SECRET)],
  );
  const r = rows[0];
  return r
    ? {
        id: Number(r.id),
        email: r.email,
        phone: r.phone,
        label: r.email ?? r.phone ?? `User #${r.id}`,
        fullName: r.full_name,
        role: r.role,
        mustChangeMpin: Number(r.must_change_mpin) === 1,
      }
    : null;
});

export async function signOut(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    const hash = keyedHash(token, env().AUTH_SECRET);
    forgetSession(hash); // end the anti-scraping exemption now, not when the proxy cache expires
    await execute("DELETE FROM sessions WHERE token_hash = ?", [hash]);
  }
  jar.delete(SESSION_COOKIE);
  await clearEditUnlock();
}
