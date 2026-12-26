/**
 * MPIN primitives (pure, no I/O): hashing, weak-PIN rules, phone normalisation, lockout schedule.
 * Never log or return a PIN or its hash from callers of this module.
 */
import { hash as argonHash, verify as argonVerify } from "@node-rs/argon2";
import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";

const scrypt = (pin: string, salt: Buffer, keylen: number, opts: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(pin, salt, keylen, opts, (err, key) => (err ? reject(err) : resolve(key))));

/**
 * Argon2id (2026-12-27; OWASP baseline m = 19 MiB, t = 2, p = 1, ~30-60 ms). Parameters are stored in each PHC string
 * ($argon2id$v=19$m=…,t=…,p=…$salt$hash), so they can be raised later; older hashes are upgraded on the next
 * successful sign-in (auth-mpin needsRehash).
 */
export const ARGON2_PARAMS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;
/** Legacy scrypt hashes (before 2026-12-27): still verified, rehashed to Argon2id on the next sign-in. */
export const SCRYPT_PARAMS = { N: 32768, r: 8, p: 1 } as const;
const maxmem = (N: number, r: number) => 128 * N * r * 2;

export const MPIN_RE = /^\d{6}$/;
export const isMpinFormat = (pin: string) => MPIN_RE.test(pin);

/** 2 = Algorithm.Argon2id (a const enum, which isolatedModules cannot read). */
const ARGON2ID = 2;
const argonOpts = { algorithm: ARGON2ID, ...ARGON2_PARAMS, outputLen: 32 } as const;

/** Argon2id PHC string. */
export async function hashMpin(pin: string): Promise<string> {
  if (!isMpinFormat(pin)) throw new Error("MPIN must be exactly 6 digits");
  return argonHash(pin, argonOpts);
}

/** Constant-time check (Argon2id, or legacy scrypt). Returns false (never throws) for malformed stored hashes. */
export async function verifyMpin(pin: string, stored: string | null | undefined): Promise<boolean> {
  const s = stored ?? "";
  if (s.startsWith("$argon2id$")) {
    try {
      return (await argonVerify(s, String(pin))) && isMpinFormat(pin);
    } catch {
      return false;
    }
  }
  const parts = s.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") {
    await dummyVerify(); // keep timing similar to a real check
    return false;
  }
  const [N, r, p] = parts.slice(1, 4).map(Number);
  if (![N, r, p].every((n) => Number.isInteger(n) && n > 0) || N > 1 << 20 || r > 32 || p > 16) return false;
  const salt = Buffer.from(parts[4], "base64url");
  const expected = Buffer.from(parts[5], "base64url");
  if (salt.length < 16 || expected.length < 16) return false;
  const key = await scrypt(String(pin), salt, expected.length, { N, r, p, maxmem: maxmem(N, r) });
  return key.length === expected.length && timingSafeEqual(key, expected) && isMpinFormat(pin);
}

/** Burns the same work as a real verification (used for unknown identifiers, to avoid a timing oracle). */
export async function dummyVerify(): Promise<void> {
  await argonHash(randomBytes(6).toString("hex"), argonOpts);
}

/** Whether a stored hash is not Argon2id with today's parameters (rehash on next successful sign-in). */
export function needsRehash(stored: string): boolean {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$/.exec(stored);
  if (!m) return true;
  return Number(m[1]) < ARGON2_PARAMS.memoryCost || Number(m[2]) < ARGON2_PARAMS.timeCost || Number(m[3]) !== ARGON2_PARAMS.parallelism;
}

/**
 * Weak-PIN rules. Returns a user-facing reason, or null when acceptable.
 * Rejects: all one digit (111111), ascending/descending runs incl. wrap-around (123456, 654321, 567890, 098765),
 * a repeated pair or triple (121212, 123123), and the PIN being changed from.
 */
export function weakMpinReason(pin: string, current?: string | null): string | null {
  if (!isMpinFormat(pin)) return "The MPIN must be exactly 6 digits.";
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return "Don’t use the same digit six times.";
  const steps = d.slice(1).map((x, i) => (x - d[i] + 10) % 10);
  if (steps.every((s) => s === 1) || steps.every((s) => s === 9)) return "Don’t use a simple sequence like 123456 or 654321.";
  if (pin === pin.slice(0, 2).repeat(3) || pin === pin.slice(0, 3).repeat(2)) return "Don’t use a repeating pattern like 121212 or 123123.";
  if (current && pin === current) return "The new MPIN must be different from the current one.";
  return null;
}

/**
 * Normalises a mobile number to E.164. Indian numbers: 10 digits (starting 6–9), optionally prefixed by 0, 91 or +91,
 * become +91XXXXXXXXXX. Other international numbers must be given with a leading + (8–15 digits). Returns null if invalid.
 */
export function normalizePhone(raw: string): string | null {
  const s = String(raw ?? "").trim().replace(/[\s\-().]/g, "");
  if (!s) return null;
  if (s.startsWith("+")) {
    const digits = s.slice(1);
    if (!/^\d{8,15}$/.test(digits) || digits.startsWith("0")) return null;
    if (digits.startsWith("91")) return /^91[6-9]\d{9}$/.test(digits) ? `+${digits}` : null;
    return `+${digits}`;
  }
  if (!/^\d+$/.test(s)) return null;
  let local = s;
  if (local.length === 11 && local.startsWith("0")) local = local.slice(1);
  else if (local.length === 12 && local.startsWith("91")) local = local.slice(2);
  return /^[6-9]\d{9}$/.test(local) ? `+91${local}` : null;
}

/** "+919876543210" -> "+91******3210" (for logs, UI lists and reports). */
export function maskPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const cc = phone.startsWith("+91") ? "+91" : phone.slice(0, 2);
  return `${cc}${"*".repeat(Math.max(0, phone.length - cc.length - 4))}${phone.slice(-4)}`;
}

/* ---------- Brute-force schedule ---------- */
export const MPIN_MAX_FAILURES = 5;
export const MPIN_LOCK_BASE_MINUTES = 15;
export const MPIN_LOCK_MAX_MINUTES = 24 * 60;

/** Lock length for the (n+1)-th lockout, where `previousLockouts` = n: 15, 30, 60, … minutes, capped at 24 h. */
export function lockMinutes(previousLockouts: number): number {
  const n = Math.max(0, Math.min(20, Math.floor(previousLockouts)));
  return Math.min(MPIN_LOCK_MAX_MINUTES, MPIN_LOCK_BASE_MINUTES * 2 ** n);
}
