/**
 * Security regressions against a real test database (runs only with TEST_DATABASE_URL; database name must end
 * with _test and is recreated):
 *  - OTP attempt counting is atomic: N concurrent wrong guesses cannot exceed OTP_MAX_ATTEMPTS, so the right
 *    code is refused afterwards; one code cannot be consumed twice.
 *  - The per-email hourly OTP request cap holds under concurrency.
 *  - Enquiry assignment only accepts an active agent/admin; a legacy status update keeps the CRM stage in sync.
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

const sent = vi.hoisted(() => [] as { to: string; body: string }[]);
vi.mock("./mail", () => ({
  sendMail: async (to: string, _subject: string, body: string) => {
    sent.push({ to, body });
    return { sent: true };
  },
}));
const jar = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.5", "user-agent": "vitest" }),
  cookies: async () => ({
    get: (k: string) => (jar.has(k) ? { value: jar.get(k) } : undefined),
    set: (k: string, v: string) => void jar.set(k, v),
    delete: (k: string) => void jar.delete(k),
  }),
}));

describe.skipIf(!TEST_URL)("security regressions (integration)", () => {
  let db: typeof import("./db");
  let auth: typeof import("./auth");

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    db = await import("./db");
    auth = await import("./auth");
    // Sign-in codes go only to staff accounts (owner decision 2026-12-16), so the OTP tests need staff users.
    for (const email of ["race@example.test", "once@example.test", "flood@example.test"]) {
      await db.execute("INSERT INTO users (email, role) VALUES (?, 'agent')", [email]);
    }
  }, 120_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  const lastCode = (email: string) => {
    const m = [...sent].reverse().find((s) => s.to === email)?.body.match(/\b(\d{6})\b/);
    if (!m) throw new Error("no code sent");
    return m[1];
  };
  const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, "0");

  it("concurrent wrong guesses are capped at 5 attempts (lockout cannot be bypassed)", async () => {
    const email = "race@example.test";
    expect((await auth.requestLoginCode(email)).ok).toBe(true);
    const code = lastCode(email);
    // 25 parallel wrong guesses: with the old read-then-increment several could be compared after the 5th.
    const results = await Promise.all(Array.from({ length: 25 }, () => auth.verifyLoginCode(email, wrong(code))));
    expect(results.every((r) => !r.ok)).toBe(true);
    const [row] = await db.query<{ attempts: number }>("SELECT attempts FROM auth_otps WHERE email = ? ORDER BY id DESC LIMIT 1", [email]);
    expect(Number(row.attempts)).toBe(5);
    // The correct code is now refused too.
    expect((await auth.verifyLoginCode(email, code)).ok).toBe(false);
  });

  it("a correct code signs in once; concurrent reuse of the same code fails", async () => {
    const email = "once@example.test";
    expect((await auth.requestLoginCode(email)).ok).toBe(true);
    const code = lastCode(email);
    const results = await Promise.all(Array.from({ length: 5 }, () => auth.verifyLoginCode(email, code)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const [s] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM sessions s JOIN users u ON u.id = s.user_id WHERE u.email = ?", [email]);
    expect(Number(s.n)).toBe(1);
  });

  it("concurrent code requests respect the per-email hourly cap", async () => {
    const email = "flood@example.test";
    const results = await Promise.all(Array.from({ length: 12 }, () => auth.requestLoginCode(email)));
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    const [row] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM auth_otps WHERE email = ?", [email]);
    expect(Number(row.n)).toBe(5);
  });

  it("enquiry assignment accepts only an active agent/admin", async () => {
    const mk = async (email: string, role: string, active = 1) =>
      (await db.execute("INSERT INTO users (email, role, is_active) VALUES (?, ?, ?)", [email, role, active])).insertId;
    const adminId = await mk("boss@example.test", "admin");
    const agentId = await mk("agent@example.test", "agent");
    const userId = await mk("buyer@example.test", "user");
    const editorId = await mk("editor@example.test", "editor");
    const retiredId = await mk("retired@example.test", "agent", 0);
    const id = (await db.execute(
      "INSERT INTO enquiries (name, phone, enquiry_type, consent, ip_hash) VALUES ('T', '9999999999', 'general', 1, ?)", ["x".repeat(64)],
    )).insertId;
    const assigned = async () => (await db.query<{ a: number | null }>("SELECT assigned_to a FROM enquiries WHERE id = ?", [id]))[0].a;

    const leads = await import("./crm/leads");
    const admin = { id: Number(adminId), role: "admin" as const };
    for (const bad of [userId, editorId, retiredId, 999_999]) {
      await expect(leads.updateLeadMeta(admin, id, { assignedTo: Number(bad) })).rejects.toThrow(/active agent or admin/);
      expect(await assigned()).toBeNull();
    }
    await leads.updateLeadMeta(admin, id, { assignedTo: Number(agentId) });
    expect(Number(await assigned())).toBe(agentId);
    await leads.updateLeadMeta(admin, id, { assignedTo: Number(adminId) });
    expect(Number(await assigned())).toBe(adminId);
    await leads.updateLeadMeta(admin, id, { assignedTo: null });
    expect(await assigned()).toBeNull();
    // A failed assignment rolls back the whole update (priority unchanged).
    await expect(leads.updateLeadMeta(admin, id, { assignedTo: Number(userId), priority: "high" })).rejects.toThrow();
    const [pr] = await db.query<{ priority: string }>("SELECT priority FROM enquiries WHERE id = ?", [id]);
    expect(pr.priority).not.toBe("high");
    // Stage moves go through the transition rules and keep the legacy status in sync (032).
    expect(await leads.moveLeadStage(admin, id, "new_lead", "won")).toEqual({ ok: true, stage: "won" });
    const [won] = await db.query<{ status: string; stage: string }>("SELECT status, stage FROM enquiries WHERE id = ?", [id]);
    expect(won).toEqual({ status: "won", stage: "won" });
    const editor = { id: Number(editorId), role: "editor" as const };
    expect((await leads.moveLeadStage(editor, id, "won", "contacted")).ok).toBe(false); // only admins reopen won leads
  });

  it("admin assets: developerLogos() runs (regression: collation mix in the pipeline_jobs join made /admin/assets 500)", async () => {
    const assets = await import("./assets/admin");
    await expect(assets.developerLogos()).resolves.toMatchObject({ rows: expect.any(Array) });
  });
});
