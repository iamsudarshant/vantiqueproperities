import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** sha256(secret:value) as hex. Used for OTP codes, session tokens and IP addresses. */
export function keyedHash(value: string, secret: string): string {
  return createHash("sha256").update(`${secret}:${value}`).digest("hex");
}

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

/** 6-digit numeric code, uniformly distributed. */
export function otpCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}
