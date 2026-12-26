/**
 * Pure logic for the app lock and build expiry: no DOM, no storage.
 * Kept separate so it can be unit-tested with `npm test` (node --test).
 */

export const PIN_LENGTH = 6;
/** Wrong attempts allowed before a wait is enforced. */
export const FREE_ATTEMPTS = 5;
/** First wait after FREE_ATTEMPTS wrong PINs; doubles with each further wrong PIN. */
export const BASE_LOCKOUT_MS = 30_000;
/** Upper bound for a single wait (the doubling stops here). */
export const MAX_LOCKOUT_MS = 24 * 60 * 60_000;
/** Background time after which the app asks for the PIN again on resume. */
export const RELOCK_AFTER_MS = 2 * 60_000;
export const PBKDF2_ITERATIONS = 210_000;
const DAY_MS = 86_400_000;

export type PinCheck = { ok: true } | { ok: false; reason: string };

/** Validates a PIN chosen at setup. Rejects wrong length, one repeated digit, and simple runs such as 123456 or 987654. */
export function checkNewPin(pin: string): PinCheck {
  if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin)) return { ok: false, reason: `Enter exactly ${PIN_LENGTH} digits.` };
  const d = [...pin].map(Number);
  if (d.every((x) => x === d[0])) return { ok: false, reason: "Don't use the same digit six times. Choose a harder PIN." };
  const steps = d.slice(1).map((x, i) => x - d[i]);
  if (steps.every((s) => s === 1)) return { ok: false, reason: "Don't use an ascending run like 123456. Choose a harder PIN." };
  if (steps.every((s) => s === -1)) return { ok: false, reason: "Don't use a descending run like 654321. Choose a harder PIN." };
  for (const period of [2, 3]) {
    if (d.every((x, i) => x === d[i % period])) return { ok: false, reason: "Don't repeat a short pattern like 121212 or 123123. Choose a harder PIN." };
  }
  return { ok: true };
}

/** Wait (ms) required after `failures` consecutive wrong PINs: 0 for the first 4, then 30 s, 60 s, 120 s… capped at 24 h. */
export function lockoutMs(failures: number): number {
  if (failures < FREE_ATTEMPTS) return 0;
  const n = failures - FREE_ATTEMPTS;
  if (n >= 32) return MAX_LOCKOUT_MS;
  return Math.min(BASE_LOCKOUT_MS * 2 ** n, MAX_LOCKOUT_MS);
}

/** Milliseconds still to wait, given the persisted "locked until" time. Never negative. */
export function remainingLockMs(lockedUntil: number, now: number): number {
  return Math.max(0, lockedUntil - now);
}

/** "0:28", "4:00", "1:02:00". */
export function formatWait(ms: number): string {
  const s = Math.ceil(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** True when the app was in the background long enough to need the PIN again. */
export function needsRelock(hiddenAt: number | null, now: number, afterMs = RELOCK_AFTER_MS): boolean {
  return hiddenAt != null && now - hiddenAt > afterMs;
}

/**
 * Build expiry. `now` should already be the "effective" time (see effectiveNow) so winding the phone clock back
 * does not revive an old copy.
 */
export function expiresAt(buildTime: number, days: number): number {
  return buildTime + days * DAY_MS;
}
export function isExpired(buildTime: number, days: number, now: number): boolean {
  if (!(days > 0)) return false; // 0 or negative disables expiry
  return now >= expiresAt(buildTime, days);
}
export function daysLeft(buildTime: number, days: number, now: number): number {
  return Math.ceil((expiresAt(buildTime, days) - now) / DAY_MS);
}
/** Latest of the device clock and the latest time this app has ever seen (a high-water mark kept in storage). */
export function effectiveNow(deviceNow: number, highWater: number | null): number {
  return Math.max(deviceNow, highWater ?? 0);
}

/* ---------- PBKDF2 (WebCrypto) ---------- */

export type PinRecord = { v: 1; iter: number; salt: string; hash: string };

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(pin: string, salt: Uint8Array, iter: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations: iter }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPin(pin: string, iter = PBKDF2_ITERATIONS): Promise<PinRecord> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { v: 1, iter, salt: b64(salt), hash: b64(await derive(pin, salt, iter)) };
}

export async function verifyPin(pin: string, rec: PinRecord): Promise<boolean> {
  const got = await derive(pin, unb64(rec.salt), rec.iter);
  const want = unb64(rec.hash);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < got.length; i++) diff |= got[i] ^ want[i];
  return diff === 0;
}

export function isPinRecord(v: unknown): v is PinRecord {
  const r = v as PinRecord | null;
  return !!r && r.v === 1 && typeof r.salt === "string" && typeof r.hash === "string" && Number.isInteger(r.iter) && r.iter >= 100_000;
}
