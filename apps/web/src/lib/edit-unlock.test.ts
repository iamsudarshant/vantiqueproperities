import { describe, expect, it, vi } from "vitest";
import { safeAdminNext } from "./safe-next";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));

describe("safeAdminNext (where the MPIN confirmation redirects)", () => {
  it.each(["/admin", "/admin/projects/12", "/admin/projects/12?section=media#media"])("keeps %s", (p) => expect(safeAdminNext(p)).toBe(p));
  it.each(["", "/", "https://evil.example/admin", "//evil.example/admin", "/admin//evil.example", "/administrator", "/admin\\..\\x", "javascript:alert(1)", "/projects/x"])(
    "falls back to /admin for %s",
    (p) => expect(safeAdminNext(p)).toBe("/admin"),
  );
});

describe("unlockValid (edit confirmation cookie)", async () => {
  process.env.AUTH_SECRET ??= "unit-test-secret-0123456789abcdef0123456789";
  process.env.DATABASE_URL ??= "postgres://vpapp@127.0.0.1:5433/unused_test";
  const { unlockValid, EDIT_UNLOCK_MINUTES } = await import("./edit-unlock");
  const { keyedHash } = await import("./crypto");
  const { env } = await import("./env");
  const now = 1_800_000_000_000;
  const make = (session: string, user: number, exp: number) => `${exp}.${keyedHash(`edit-unlock|${session}|${user}|${exp}`, env().AUTH_SECRET)}`;
  const exp = now + 10 * 60_000;
  it("accepts a cookie for this session and user", () => expect(unlockValid(make("s1", 7, exp), "s1", 7, now)).toBe(true));
  it("rejects another session, another user, expiry, tampering and junk", () => {
    expect(unlockValid(make("s1", 7, exp), "s2", 7, now)).toBe(false);
    expect(unlockValid(make("s1", 7, exp), "s1", 8, now)).toBe(false);
    expect(unlockValid(make("s1", 7, now - 1), "s1", 7, now)).toBe(false);
    expect(unlockValid(make("s1", 7, exp).replace(/^\d+/, String(exp + 1)), "s1", 7, now)).toBe(false);
    expect(unlockValid(make("s1", 7, now + (EDIT_UNLOCK_MINUTES + 5) * 60_000), "s1", 7, now)).toBe(false);
    expect(unlockValid("garbage", "s1", 7, now)).toBe(false);
    expect(unlockValid(undefined, "s1", 7, now)).toBe(false);
    expect(unlockValid(make("s1", 7, exp), null, 7, now)).toBe(false);
  });
});
