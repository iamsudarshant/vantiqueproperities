import "server-only";
import { clientIpHash, createSession, currentSessionHash, normalizeEmail, revokeSessions, type Role } from "./auth";
import { execute, query } from "./db";
import { logRequestEvent, noteAuthFailure } from "./security/request";
import { grantEditUnlock } from "./edit-unlock";
import { dummyVerify, hashMpin, isMpinFormat, lockMinutes, MPIN_MAX_FAILURES, needsRehash, normalizePhone, verifyMpin, weakMpinReason } from "./mpin";

/**
 * MPIN sign-in (identifier + 6-digit PIN). A 6-digit PIN has only 10^6 values, so every check goes through
 * `attemptMpin`, which reserves an attempt with a single conditional UPDATE *before* comparing: N concurrent wrong
 * guesses can never get more than MPIN_MAX_FAILURES comparisons per lock window (same pattern as the OTP counter).
 * After MPIN_MAX_FAILURES failures the account is locked for 15 min, doubling on each repeat lockout (max 24 h).
 *
 * Never log, audit or return a PIN or its hash.
 */

export type IdentifierKind = "email" | "phone";

/** Shown for unknown identifier, wrong PIN, locked or disabled account alike (no account enumeration). */
export const MPIN_GENERIC_ERROR = "Those sign-in details are not correct. After 5 failed attempts, MPIN sign-in is paused for at least 15 minutes.";

type MpinUser = { id: number; mpin_hash: string | null; is_active: number; role: Role; must_change_mpin: number; mpin_lockouts: number };
type AttemptResult = "ok" | "wrong" | "locked";

async function audit(action: string, actorId: number | null, entityId: number | null, diff: Record<string, unknown>): Promise<void> {
  await execute("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (?, ?, 'user', ?, ?)", [
    actorId, action, entityId == null ? null : String(entityId), JSON.stringify(diff),
  ]).catch(() => {}); // auditing must never break sign-in
}

/** Sets the lock once the failure budget is spent. Optimistic on mpin_lockouts so exactly one caller wins (and audits). */
async function lockIfExhausted(userId: number, ipHash: string | null): Promise<void> {
  const [u] = await query<{ mpin_lockouts: number; mpin_failed_count: number; locked: number }>(
    "SELECT mpin_lockouts, mpin_failed_count, (mpin_locked_until IS NOT NULL AND mpin_locked_until > UTC_TIMESTAMP()) locked FROM users WHERE id = ?",
    [userId],
  );
  if (!u || Number(u.locked) === 1 || Number(u.mpin_failed_count) < MPIN_MAX_FAILURES) return;
  const prev = Number(u.mpin_lockouts);
  const minutes = lockMinutes(prev);
  const res = await execute(
    `UPDATE users SET mpin_locked_until = UTC_TIMESTAMP() + INTERVAL ? MINUTE, mpin_failed_count = 0, mpin_lockouts = mpin_lockouts + 1
      WHERE id = ? AND mpin_lockouts = ? AND mpin_failed_count >= ?`,
    [minutes, userId, prev, MPIN_MAX_FAILURES],
  );
  if (res.affectedRows === 1) {
    await audit("auth.mpin_lockout", null, userId, { minutes, lockout_number: prev + 1, ip_hash: ipHash });
    await logRequestEvent({ category: "auth", severity: "high", event: "auth.mpin_lockout", userId, detail: { minutes, lockout_number: prev + 1 }, always: true });
  }
}

/** One rate-limited PIN check for an existing account. */
export async function attemptMpin(user: Pick<MpinUser, "id" | "mpin_hash">, pin: string, ipHash: string | null): Promise<AttemptResult> {
  const reserved = await execute(
    `UPDATE users SET mpin_failed_count = mpin_failed_count + 1
      WHERE id = ? AND is_active = 1 AND mpin_hash IS NOT NULL
        AND (mpin_locked_until IS NULL OR mpin_locked_until <= UTC_TIMESTAMP())
        AND mpin_failed_count < ?`,
    [user.id, MPIN_MAX_FAILURES],
  );
  if (reserved.affectedRows !== 1) {
    await dummyVerify();
    await lockIfExhausted(user.id, ipHash);
    return "locked";
  }
  if (await verifyMpin(pin, user.mpin_hash)) {
    await execute("UPDATE users SET mpin_failed_count = 0, mpin_lockouts = 0, mpin_locked_until = NULL WHERE id = ?", [user.id]);
    return "ok";
  }
  await lockIfExhausted(user.id, ipHash);
  return "wrong";
}

export function parseIdentifier(kind: IdentifierKind, raw: string): string | null {
  if (kind === "phone") return normalizePhone(raw);
  const email = normalizeEmail(String(raw ?? ""));
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254 ? email : null;
}

export async function findMpinUser(kind: IdentifierKind, identifier: string): Promise<MpinUser | null> {
  const col = kind === "phone" ? "phone" : "email";
  const [u] = await query<MpinUser>(
    `SELECT id, mpin_hash, is_active, role, must_change_mpin, mpin_lockouts FROM users WHERE ${col} = ? LIMIT 1`,
    [identifier],
  );
  return u ? { ...u, id: Number(u.id) } : null;
}

/** Signs in with identifier + MPIN. On success a session is created exactly like the email-code flow. */
export async function signInWithMpin(
  kind: IdentifierKind,
  rawIdentifier: string,
  pin: string,
): Promise<{ ok: true; role: Role; mustChangeMpin: boolean } | { ok: false; error: string }> {
  const fail = { ok: false as const, error: MPIN_GENERIC_ERROR };
  const ipHash = await clientIpHash();
  const identifier = parseIdentifier(kind, rawIdentifier);
  const user = identifier && isMpinFormat(pin) ? await findMpinUser(kind, identifier) : null;
  // Staff-only sign-in (owner decision 2026-12-16): a buyer ('user') account is treated like an unknown one.
  if (!user || !user.mpin_hash || !user.is_active || user.role === "user") {
    await dummyVerify(); // same cost as a real check
    const reason = !identifier ? "invalid_identifier" : !user ? "unknown_identifier" : user.role === "user" ? "not_staff" : !user.mpin_hash ? "no_mpin" : "disabled";
    await audit("auth.mpin_failure", null, user?.id ?? null, { reason, kind, ip_hash: ipHash });
    await noteAuthFailure("auth.mpin_failure", { reason, kind }, user?.id ?? null);
    return fail;
  }
  const result = await attemptMpin(user, pin, ipHash);
  if (result !== "ok") {
    const reason = result === "locked" ? "locked" : "wrong_mpin";
    await audit("auth.mpin_failure", null, user.id, { reason, kind, ip_hash: ipHash });
    await noteAuthFailure("auth.mpin_failure", { reason, kind }, user.id);
    return fail;
  }
  if (needsRehash(user.mpin_hash)) await execute("UPDATE users SET mpin_hash = ? WHERE id = ?", [await hashMpin(pin), user.id]);
  await execute("UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?", [user.id]);
  await createSession(user.id);
  await audit("auth.mpin_success", user.id, user.id, { kind, ip_hash: ipHash });
  await logRequestEvent({ category: "auth", severity: "info", event: "auth.login_success", userId: user.id, detail: { method: "mpin", kind }, always: true });
  return { ok: true, role: user.role, mustChangeMpin: Number(user.must_change_mpin) === 1 };
}

export type ChangeResult = { ok: boolean; field?: "current" | "next" | "confirm"; message: string };

/** Changes the signed-in user's MPIN. The current PIN check counts toward the lockout. Other sessions are revoked. */
export async function changeOwnMpin(userId: number, current: string, next: string, confirm: string): Promise<ChangeResult> {
  const [u] = await query<{ id: number; mpin_hash: string | null }>("SELECT id, mpin_hash FROM users WHERE id = ? AND is_active = 1", [userId]);
  if (!u?.mpin_hash) return { ok: false, field: "current", message: "MPIN sign-in is not set up for this account. Ask an admin to set one." };
  if (!isMpinFormat(current)) return { ok: false, field: "current", message: "Enter your current 6-digit MPIN." };
  if (!isMpinFormat(next)) return { ok: false, field: "next", message: "The new MPIN must be exactly 6 digits." };
  if (next !== confirm) return { ok: false, field: "confirm", message: "The two new MPINs don’t match." };
  const weak = weakMpinReason(next, current);
  if (weak) return { ok: false, field: "next", message: weak };

  const ipHash = await clientIpHash();
  const result = await attemptMpin({ id: Number(u.id), mpin_hash: u.mpin_hash }, current, ipHash);
  if (result !== "ok") {
    await audit("auth.mpin_change_failure", userId, userId, { reason: result === "locked" ? "locked" : "wrong_mpin", ip_hash: ipHash });
    await noteAuthFailure("auth.mpin_change_failure", { reason: result === "locked" ? "locked" : "wrong_mpin" }, userId);
    return {
      ok: false,
      field: "current",
      message: result === "locked" ? "Too many wrong attempts. MPIN changes are paused for at least 15 minutes." : "Your current MPIN is not correct.",
    };
  }
  await execute(
    `UPDATE users SET mpin_hash = ?, mpin_set_at = UTC_TIMESTAMP(), must_change_mpin = 0,
            mpin_failed_count = 0, mpin_lockouts = 0, mpin_locked_until = NULL WHERE id = ?`,
    [await hashMpin(next), userId],
  );
  await revokeSessions(userId, await currentSessionHash());
  await audit("auth.mpin_change", userId, userId, { other_sessions_revoked: true, ip_hash: ipHash });
  return { ok: true, message: "MPIN changed. You have been signed out on all other devices." };
}

/**
 * Admin sets a temporary MPIN for another user. The user must choose a new one at next sign-in (must_change_mpin=1);
 * the lock is cleared and all their sessions are revoked.
 */
export async function adminResetMpin(actorId: number, targetId: number, tempPin: string): Promise<{ ok: boolean; message: string }> {
  if (actorId === targetId) return { ok: false, message: "Change your own MPIN from Account → Security." };
  if (!isMpinFormat(tempPin)) return { ok: false, message: "The temporary MPIN must be exactly 6 digits." };
  const weak = weakMpinReason(tempPin);
  if (weak) return { ok: false, message: weak };
  const res = await execute(
    `UPDATE users SET mpin_hash = ?, mpin_set_at = UTC_TIMESTAMP(), must_change_mpin = 1,
            mpin_failed_count = 0, mpin_lockouts = 0, mpin_locked_until = NULL WHERE id = ?`,
    [await hashMpin(tempPin), targetId],
  );
  if (res.affectedRows !== 1) return { ok: false, message: "User not found." };
  await revokeSessions(targetId);
  await audit("user.mpin_reset", actorId, targetId, { must_change_mpin: 1, sessions_revoked: true });
  return { ok: true, message: "Temporary MPIN set. Share it privately; they must change it when they next sign in." };
}

/**
 * Re-confirms the signed-in staff member's MPIN before website editing (lib/edit-unlock). Uses the same failure
 * counter and lockout as sign-in. Never logs the PIN.
 */
export async function confirmMpinForEdit(userId: number, pin: string): Promise<{ ok: true } | { ok: false; error: string; noMpin?: boolean }> {
  const [u] = await query<{ id: number; mpin_hash: string | null }>("SELECT id, mpin_hash FROM users WHERE id = ? AND is_active = 1", [userId]);
  if (!u) return { ok: false, error: MPIN_GENERIC_ERROR };
  if (!u.mpin_hash) return { ok: false, noMpin: true, error: "Set an MPIN under Your account → Security first, then try again." };
  if (!isMpinFormat(pin)) return { ok: false, error: "Enter your 6-digit MPIN." };
  const ipHash = await clientIpHash();
  const r = await attemptMpin(u, pin, ipHash);
  if (r !== "ok") {
    await audit("auth.edit_unlock_failure", userId, userId, { reason: r, ip_hash: ipHash });
    return { ok: false, error: r === "locked" ? "Too many wrong MPINs. Editing is paused for at least 15 minutes." : "That MPIN is not correct." };
  }
  const sessionHash = await currentSessionHash();
  if (!sessionHash) return { ok: false, error: "Your session ended. Sign in again." };
  await grantEditUnlock(sessionHash, userId);
  await audit("auth.edit_unlock", userId, userId, { ip_hash: ipHash });
  return { ok: true };
}
