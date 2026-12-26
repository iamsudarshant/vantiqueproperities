import "server-only";
import { cookies } from "next/headers";
import { keyedHash, safeEqualHex } from "./crypto";
import { env } from "./env";

/**
 * "Edit unlock" (owner request 2026-12-16): before staff edit a project from the website, they confirm their MPIN.
 * The unlock is a short-lived httpOnly cookie bound to the current session and user, so it cannot be copied to
 * another session. Signing in counts as a fresh confirmation. Each editor visit slides it.
 *
 * This guards against someone using a signed-in device left unattended; the server actions still check roles.
 */
export const EDIT_UNLOCK_COOKIE = "vp_edit_unlock";
export const EDIT_UNLOCK_MINUTES = 30;

const sign = (sessionHash: string, userId: number, exp: number) => keyedHash(`edit-unlock|${sessionHash}|${userId}|${exp}`, env().AUTH_SECRET);

/** Pure check of a cookie value (exported for tests). */
export function unlockValid(value: string | undefined, sessionHash: string | null, userId: number, now = Date.now()): boolean {
  if (!value || !sessionHash) return false;
  const m = /^(\d{10,16})\.([a-f0-9]{32,128})$/.exec(value);
  if (!m) return false;
  const exp = Number(m[1]);
  if (!(exp > now) || exp > now + EDIT_UNLOCK_MINUTES * 60_000 + 60_000) return false;
  return safeEqualHex(m[2], sign(sessionHash, userId, exp));
}

/** Sets (or slides) the unlock for this session. Call only from a server action / route handler. */
export async function grantEditUnlock(sessionHash: string, userId: number): Promise<void> {
  const exp = Date.now() + EDIT_UNLOCK_MINUTES * 60_000;
  (await cookies()).set(EDIT_UNLOCK_COOKIE, `${exp}.${sign(sessionHash, userId, exp)}`, {
    httpOnly: true, secure: env().NODE_ENV === "production", sameSite: "lax", path: "/", maxAge: EDIT_UNLOCK_MINUTES * 60,
  });
}

export async function clearEditUnlock(): Promise<void> {
  (await cookies()).delete(EDIT_UNLOCK_COOKIE);
}

export async function editUnlocked(sessionHash: string | null, userId: number): Promise<boolean> {
  return unlockValid((await cookies()).get(EDIT_UNLOCK_COOKIE)?.value, sessionHash, userId);
}
