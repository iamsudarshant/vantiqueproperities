/**
 * Auto-block incidents and the grouped "Blocked visitors" actions against a real test database (runs only with
 * TEST_DATABASE_URL; the database name must end with _test and is recreated, then migrated through 036):
 *  - an automatic block writes ip_blocks + security_block_incidents with the activity snapshot;
 *  - a repeat offence after expiry gets repeat_number 2;
 *  - session validation against the real sessions table (live, expired, inactive user);
 *  - listOffenders groups per IP; unblock / block permanently / allow are audited and never delete rows.
 */
import { resetTestDatabase } from "@/test/pg-test-db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const TEST_URL = process.env.TEST_DATABASE_URL;

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "198.51.100.200", "user-agent": "vitest" }),
  cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }),
}));

describe.skipIf(!TEST_URL)("security blocks (integration)", () => {
  let db: typeof import("../db");
  let enforce: typeof import("./enforce");
  let risk: typeof import("./risk");
  let admin: typeof import("./admin");
  let session: typeof import("./session");
  let settings: typeof import("./settings");
  let adminId = 0;

  beforeAll(async () => {
    await resetTestDatabase(TEST_URL);
    process.env.DATABASE_URL = TEST_URL;
    process.env.AUTH_SECRET ??= "integration-test-secret-0123456789abcdef";
    db = await import("../db");
    enforce = await import("./enforce");
    risk = await import("./risk");
    admin = await import("./admin");
    session = await import("./session");
    settings = await import("./settings");
    adminId = Number((await db.execute("INSERT INTO users (email, role) VALUES ('sec-admin@example.test', 'admin')")).insertId);
  }, 180_000);

  afterAll(async () => {
    await db?.pool().end();
  });

  it("036 turns auto-blocking on with 30-minute blocks", async () => {
    const s = await settings.loadSecuritySettings();
    expect(s.autoBlockEnabled).toBe(true);
    expect(s.autoBlockMinutes).toBe(30);
    expect(s.autoBlockLoopback).toBe(false);
  });

  const waitFor = async (fn: () => Promise<boolean>) => {
    for (let i = 0; i < 100; i++) {
      if (await fn()) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("timed out");
  };

  it("an automatic block writes a block row and a detailed incident; a repeat offence is #2", async () => {
    const ip = "203.0.113.70";
    globalThis.__vpSecuritySettings = { value: settings.parseSettings([{ k: "risk_block_score", v: "40" }]), loadedAt: Date.now() + 3_600_000, loading: null };
    const offend = () => {
      for (let i = 0; i < 4; i++) risk.recordActivity(ip, "/projects", "python-requests/2.31.0", null);
      for (let i = 0; i < 3; i++) {
        risk.recordActivity(ip, "/.env", "python-requests/2.31.0", null);
        enforce.noteSignal(ip, { kind: "probe" }, { route: "/.env", ua: "python-requests/2.31.0", validatedSession: false, ipSource: "xff-direct" });
      }
    };
    offend();
    const count = async () => Number((await db.query<{ n: number }>("SELECT COUNT(*) n FROM security_block_incidents WHERE ip = ?", [ip]))[0].n);
    await waitFor(async () => (await count()) === 1);
    const [i1] = await db.query<{ block_id: number; repeat_number: number; request_count: number; paths_json: string; network: string; mins: number }>(
      "SELECT block_id, repeat_number, request_count, paths_json, network, TIMESTAMPDIFF(MINUTE, blocked_at, expires_at) mins FROM security_block_incidents WHERE ip = ?",
      [ip],
    );
    expect(i1).toMatchObject({ repeat_number: 1, request_count: 7, network: "203.0.113.0/24", mins: 30 });
    expect(JSON.parse(i1.paths_json)).toEqual([{ path: "/projects", count: 4 }, { path: "/.env", count: 3 }]);
    const [b1] = await db.query<{ source: string; mins: number }>("SELECT source, TIMESTAMPDIFF(MINUTE, created_at, expires_at) mins FROM ip_blocks WHERE id = ?", [i1.block_id]);
    expect(b1).toEqual({ source: "auto", mins: 30 });

    // Expire it (simulated clock), then repeat the behaviour.
    await db.execute("UPDATE ip_blocks SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 SECOND WHERE id = ?", [i1.block_id]);
    globalThis.__vpBlocklist = undefined;
    const { refreshBlocklist, blocklistDecision } = await import("./blocklist");
    await refreshBlocklist();
    expect(blocklistDecision(ip).action).toBe("none");
    offend();
    await waitFor(async () => (await count()) === 2);
    const [i2] = await db.query<{ repeat_number: number }>("SELECT repeat_number FROM security_block_incidents WHERE ip = ? ORDER BY id DESC LIMIT 1", [ip]);
    expect(i2.repeat_number).toBe(2);
  });

  it("validates sessions against the sessions table (live / expired / inactive user)", async () => {
    const { keyedHash } = await import("../crypto");
    const secret = process.env.AUTH_SECRET!;
    const mkUser = async (email: string, active: number) => Number((await db.execute("INSERT INTO users (email, role, is_active) VALUES (?, 'user', ?)", [email, active])).insertId);
    const live = "L".repeat(43), expired = "E".repeat(43), inactive = "I".repeat(43);
    const u1 = await mkUser("live@example.test", 1);
    const u2 = await mkUser("inactive@example.test", 0);
    await db.execute("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 1 DAY)", [u1, keyedHash(live, secret)]);
    await db.execute("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, UTC_TIMESTAMP() - INTERVAL 1 MINUTE)", [u1, keyedHash(expired, secret)]);
    await db.execute("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 1 DAY)", [u2, keyedHash(inactive, secret)]);
    session.resetSessionCacheForTests();
    expect(await session.validateSession(live, "198.51.100.1")).toMatchObject({ valid: true, role: "user", userId: u1 });
    expect((await session.validateSession(expired, "198.51.100.1")).valid).toBe(false);
    expect((await session.validateSession(inactive, "198.51.100.1")).valid).toBe(false);
  });

  it("groups offenders and runs audited admin actions without deleting anything", async () => {
    const ip = "203.0.113.70";
    const { offenders, tableReady } = await admin.listOffenders();
    expect(tableReady).toBe(true);
    const o = offenders.find((x) => x.ip === ip)!;
    expect(o).toMatchObject({ totalBlocks: 2, status: "blocked" });
    expect(o.incidents.map((i) => i.repeat_number)).toEqual([2, 1]);

    const before = Number((await db.query<{ n: number }>("SELECT COUNT(*) n FROM ip_blocks"))[0].n);
    expect(await admin.offenderAction(adminId, ip, "unblock", "x", "198.51.100.200")).toMatchObject({ ok: false }); // reason too short
    expect(await admin.offenderAction(adminId, ip, "unblock", "False positive (test)", "198.51.100.200")).toMatchObject({ ok: true });
    expect((await admin.listOffenders()).offenders.find((x) => x.ip === ip)!.status).toBe("not_blocked");
    expect(await admin.offenderAction(adminId, ip, "block_permanently", "Repeat scraper (test)", "198.51.100.200")).toMatchObject({ ok: true });
    expect((await admin.listOffenders()).offenders.find((x) => x.ip === ip)!.status).toBe("blocked_permanently");
    expect(await admin.offenderAction(adminId, ip, "allow", "Partner crawler (test)", "198.51.100.200")).toMatchObject({ ok: true });
    expect((await admin.listOffenders()).offenders.find((x) => x.ip === ip)!.status).toBe("allowlisted");
    expect(await admin.offenderAction(adminId, "127.0.0.1", "block_permanently", "Should be refused", "198.51.100.200")).toMatchObject({ ok: false });

    const after = Number((await db.query<{ n: number }>("SELECT COUNT(*) n FROM ip_blocks"))[0].n);
    expect(after).toBe(before + 2); // permanent block + allow added; nothing deleted
    const [{ n: incidents }] = await db.query<{ n: number }>("SELECT COUNT(*) n FROM security_block_incidents WHERE ip = ?", [ip]);
    expect(Number(incidents)).toBe(2);
    const audits = (await db.query<{ action: string }>("SELECT action FROM audit_log WHERE action LIKE 'security.%' ORDER BY id")).map((a) => a.action);
    expect(audits).toEqual(expect.arrayContaining(["security.unblock", "security.offender_unblock", "security.block", "security.offender_block_permanently", "security.allow", "security.offender_allow"]));
  });
});
