/**
 * MPIN brute-force protection against a real test database (runs only with TEST_DATABASE_URL; the database name must
 * end with _test and is recreated). All PINs are made up.
 *  - N parallel wrong guesses get at most 5 comparisons, then the account locks (and the right PIN is refused).
 *  - Locks escalate (15 -> 30 min), success resets the counters.
 *  - Unknown identifier and wrong PIN return the identical error.
 *  - Changing the MPIN revokes the other sessions; the old PIN stops working. Admin reset forces a change.
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9", "user-agent": "vitest" }),
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
}));

describe.skipIf(!TEST_URL)("MPIN sign-in (integration)", () => {
  let db: typeof import("./db");
  let m: typeof import("./auth-mpin");
  let mpin: typeof import("./mpin");

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    db = await import("./db");
    m = await import("./auth-mpin");
    mpin = await import("./mpin");
  }, 120_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const mkUser = async (col: "email" | "phone", value: string, pin: string, role = "admin") =>
    (await db.execute(`INSERT INTO users (${col}, role, mpin_hash, mpin_set_at) VALUES (?, ?, ?, UTC_TIMESTAMP())`, [value, role, await mpin.hashMpin(pin)])).insertId;
  const row = async (id: number) =>
    (await db.query<{ mpin_failed_count: number; mpin_lockouts: number; locked_min: number | null; must_change_mpin: number }>(
      "SELECT mpin_failed_count, mpin_lockouts, must_change_mpin, TIMESTAMPDIFF(MINUTE, UTC_TIMESTAMP(), mpin_locked_until) locked_min FROM users WHERE id = ?",
      [id],
    ))[0];
  const auditCount = async (action: string, id: number, reason?: string) =>
    Number((await db.query<{ n: number }>(
      `SELECT COUNT(*) n FROM audit_log WHERE action = ? AND entity_id = ? ${reason ? "AND JSON_VALUE(diff_json, '$.reason') = ?" : ""}`,
      reason ? [action, String(id), reason] : [action, String(id)],
    ))[0].n);

  it("25 parallel wrong attempts: exactly 5 comparisons, then locked for 15 min; the correct PIN is refused while locked", async () => {
    const id = await mkUser("email", "race-mpin@example.test", "580412");
    const results = await Promise.all(Array.from({ length: 25 }, () => m.signInWithMpin("email", "race-mpin@example.test", "902741")));
    expect(results.every((r) => !r.ok)).toBe(true);
    expect(await auditCount("auth.mpin_failure", id, "wrong_mpin")).toBe(5);
    expect(await auditCount("auth.mpin_failure", id, "locked")).toBe(20);
    expect(await auditCount("auth.mpin_lockout", id)).toBe(1);
    const r = await row(id);
    expect(Number(r.mpin_lockouts)).toBe(1);
    expect(Number(r.locked_min)).toBeGreaterThanOrEqual(14);
    expect(Number(r.locked_min)).toBeLessThanOrEqual(15);
    expect((await m.signInWithMpin("email", "race-mpin@example.test", "580412")).ok).toBe(false);
  });

  it("repeat lockouts escalate; a success resets the counters", async () => {
    const id = await mkUser("phone", "+919800000001", "271828");
    for (let i = 0; i < 5; i++) await m.signInWithMpin("phone", "9800000001", "314159");
    expect(Number((await row(id)).locked_min)).toBeGreaterThanOrEqual(14);
    await db.execute("UPDATE users SET mpin_locked_until = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?", [id]);
    await Promise.all(Array.from({ length: 10 }, () => m.signInWithMpin("phone", "+91 98000 00001", "314159")));
    const r = await row(id);
    expect(Number(r.mpin_lockouts)).toBe(2);
    expect(Number(r.locked_min)).toBeGreaterThanOrEqual(29);
    // Lock expires -> correct PIN works and clears everything.
    await db.execute("UPDATE users SET mpin_locked_until = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?", [id]);
    jar.clear();
    const ok = await m.signInWithMpin("phone", "09800000001", "271828");
    expect(ok).toMatchObject({ ok: true, role: "admin", mustChangeMpin: false });
    // The session cookie is set (a fresh sign-in also sets the edit-unlock cookie, see createSession / lib/edit-unlock).
    expect(jar.has("vp_session")).toBe(true);
    const after = await row(id);
    expect([Number(after.mpin_failed_count), Number(after.mpin_lockouts), after.locked_min]).toEqual([0, 0, null]);
    expect(await auditCount("auth.mpin_success", id)).toBe(1);
  });

  it("unknown identifier and wrong PIN give the identical generic error; audit rows never contain the PIN", async () => {
    await mkUser("email", "generic@example.test", "135792");
    const unknown = await m.signInWithMpin("email", "nobody@example.test", "135792");
    const wrong = await m.signInWithMpin("email", "generic@example.test", "246813");
    const unknownPhone = await m.signInWithMpin("phone", "9811111111", "135792");
    expect(unknown).toEqual(wrong);
    expect(unknownPhone).toEqual(wrong);
    expect(wrong).toEqual({ ok: false, error: m.MPIN_GENERIC_ERROR });
    const [leak] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM audit_log WHERE diff_json LIKE '%135792%' OR diff_json LIKE '%246813%' OR diff_json LIKE '%scrypt%'");
    expect(Number(leak.n)).toBe(0);
  });

  it("changing the MPIN revokes other sessions, keeps this one, and the old PIN stops working", async () => {
    const id = await mkUser("email", "changer@example.test", "580412");
    jar.clear();
    expect((await m.signInWithMpin("email", "changer@example.test", "580412")).ok).toBe(true); // "other device"
    jar.clear();
    expect((await m.signInWithMpin("email", "changer@example.test", "580412")).ok).toBe(true); // this device (jar)
    expect(Number((await db.query<{ n: number }>("SELECT COUNT(*) n FROM sessions WHERE user_id = ?", [id]))[0].n)).toBe(2);

    expect(await m.changeOwnMpin(id, "580412", "123456", "123456")).toMatchObject({ ok: false, field: "next" });
    expect(await m.changeOwnMpin(id, "580412", "580412", "580412")).toMatchObject({ ok: false, field: "next" });
    expect(await m.changeOwnMpin(id, "580412", "902741", "902742")).toMatchObject({ ok: false, field: "confirm" });
    expect(await m.changeOwnMpin(id, "111112", "902741", "902741")).toMatchObject({ ok: false, field: "current" });
    expect(await m.changeOwnMpin(id, "580412", "902741", "902741")).toMatchObject({ ok: true });

    const sessions = await db.query<{ n: number }>("SELECT COUNT(*) n FROM sessions WHERE user_id = ?", [id]);
    expect(Number(sessions[0].n)).toBe(1);
    expect((await m.signInWithMpin("email", "changer@example.test", "580412")).ok).toBe(false);
    expect((await m.signInWithMpin("email", "changer@example.test", "902741")).ok).toBe(true);
    expect(await auditCount("auth.mpin_change", id)).toBe(1);
  });

  it("admin reset sets a temporary MPIN, forces a change and signs the user out everywhere", async () => {
    const adminId = await mkUser("email", "boss-mpin@example.test", "580412");
    const id = await mkUser("phone", "+919822222222", "271828", "editor");
    jar.clear();
    await m.signInWithMpin("phone", "9822222222", "271828");
    expect(await m.adminResetMpin(adminId, adminId, "902741")).toMatchObject({ ok: false });
    expect(await m.adminResetMpin(adminId, id, "111111")).toMatchObject({ ok: false });
    expect(await m.adminResetMpin(adminId, id, "902741")).toMatchObject({ ok: true });
    expect(Number((await row(id)).must_change_mpin)).toBe(1);
    expect(Number((await db.query<{ n: number }>("SELECT COUNT(*) n FROM sessions WHERE user_id = ?", [id]))[0].n)).toBe(0);
    expect(await m.signInWithMpin("phone", "9822222222", "902741")).toMatchObject({ ok: true, mustChangeMpin: true });
    expect(await auditCount("user.mpin_reset", id)).toBe(1);
  });

  it("phone-only and email-only users coexist (email nullable, phone unique)", async () => {
    await expect(db.execute("INSERT INTO users (phone) VALUES ('+919822222222')")).rejects.toThrow(/Duplicate/);
    await expect(db.execute("INSERT INTO users (email, phone) VALUES (NULL, NULL)")).rejects.toThrow();
  });
});
