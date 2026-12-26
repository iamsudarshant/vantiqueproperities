import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Auto-block lifecycle (owner decision 2026-11-24): block for 30 minutes -> access returns on expiry -> a repeat of
 * the behaviour blocks again (repeat #2) -> never for signed-in sessions, verified crawlers or loopback.
 * ../db is replaced by an in-memory fake that records ip_blocks and security_block_incidents inserts.
 */

type Row = Record<string, unknown>;
const fake = vi.hoisted(() => ({ blocks: [] as Row[], incidents: [] as Row[], nextId: 1, events: [] as unknown[][] }));

vi.mock("../db", () => ({
  query: async (sql: string, params: unknown[] = []) => {
    if (/FROM security_block_incidents/.test(sql)) {
      const blockIds = new Set(fake.blocks.filter((b) => b.ip === params[1]).map((b) => b.id));
      return [{ n: fake.incidents.filter((i) => (i.ip === params[0] || blockIds.has(i.block_id)) && i.rule !== params[2]).length }];
    }
    if (/FROM ip_blocks/.test(sql)) return [];
    if (/FROM security_settings/.test(sql)) return [];
    return [];
  },
  execute: async (sql: string, params: unknown[] = []) => {
    const id = fake.nextId++;
    if (/INSERT INTO ip_blocks/.test(sql)) fake.blocks.push({ id, ip: params[0], reason: params[2], rule: params[3], minutes: params[4] });
    else if (/INSERT INTO security_block_incidents/.test(sql)) {
      const cols = sql.match(/\(([^)]+)\) VALUES/)![1].split(",").map((c) => c.trim());
      fake.incidents.push({ id, ...Object.fromEntries(cols.map((c, i) => [c, params[i]])) });
    } else if (/INSERT INTO security_events/.test(sql)) {
      for (let i = 0; i < params.length; i += 11) fake.events.push(params.slice(i, i + 11)); // multi-row batch
    }
    return { insertId: id, affectedRows: 1 };
  },
}));

const markerHeaders = vi.hoisted(() => ({ current: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => markerHeaders.current }));

import { flushSecurityEvents, resetEventStateForTests } from "./events";
import { AUTO_BLOCKS_PER_NETWORK, autoBlockSkipReason, loopbackBlockingAllowed, noteSignal } from "./enforce";
import { SHARED_ADDRESS_RULE } from "./incidents";
import { gate } from "./gate";
import { SlidingWindowLimiter } from "./limiter";
import { recordActivity, resetRiskTrackerForTests } from "./risk";
import { SESSION_MARKER_HEADER, sessionMarker } from "./session";
import { parseSettings, type SecuritySettings } from "./settings";

const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const IP = "203.0.113.50";

function useSettings(extra: { k: string; v: string }[] = []): SecuritySettings {
  const value = parseSettings([{ k: "risk_block_score", v: "40" }, ...extra]); // 3 probes (45) reach the threshold
  globalThis.__vpSecuritySettings = { value, loadedAt: Date.now() + 3_600_000, loading: null };
  return value;
}

const settle = () => new Promise((r) => setTimeout(r, 20));
const req = (path: string, ip: string, validatedSession = false) => ({
  method: "GET", pathname: path, validatedSession, headers: new Headers({ "x-forwarded-for": ip, "user-agent": BROWSER }),
});

function probe(ip: string, ctx = { validatedSession: false as boolean | undefined }) {
  recordActivity(ip, "/wp-login.php", BROWSER, null);
  noteSignal(ip, { kind: "probe" }, { route: "/wp-login.php", ua: BROWSER, ...ctx });
}

beforeEach(() => {
  fake.blocks = [];
  fake.incidents = [];
  fake.events = [];
  fake.nextId = 1;
  process.env.AUTH_SECRET = "unit-test-secret-0123456789abcdef";
  globalThis.__vpBlocklist = { entries: [], loadedAt: Date.now() + 3_600_000, loading: null, ok: true };
  globalThis.__vpAutoBlockInflight = undefined;
  globalThis.__vpAutoBlockRate = undefined;
  markerHeaders.current = new Headers();
  resetRiskTrackerForTests();
  resetEventStateForTests();
  useSettings();
});
afterEach(() => resetEventStateForTests());

describe("auto-block lifecycle", () => {
  it("blocks for 30 minutes with a full incident, lets access return on expiry, and blocks a repeat offence again", async () => {
    const limiter = new SlidingWindowLimiter();
    for (let i = 0; i < 5; i++) recordActivity(IP, "/projects", BROWSER, "IN");
    probe(IP);
    probe(IP);
    expect(fake.blocks).toHaveLength(0); // 30 < 40
    probe(IP);
    await settle();

    expect(fake.blocks).toHaveLength(1);
    expect(fake.blocks[0]).toMatchObject({ ip: IP, minutes: 30 });
    expect(String(fake.blocks[0].reason)).toMatch(/offence #1/);
    expect(fake.incidents).toHaveLength(1);
    const inc = fake.incidents[0];
    expect(inc).toMatchObject({ ip: IP, network: "203.0.113.0/24", repeat_number: 1, block_id: fake.blocks[0].id, request_count: 8, country: "IN" });
    expect(JSON.parse(String(inc.paths_json))).toEqual([{ path: "/projects", count: 5 }, { path: "/wp-login.php", count: 3 }]);
    expect(JSON.parse(String(inc.user_agents_json))).toEqual([{ ua: BROWSER, count: 8 }]);
    expect(Number(inc.risk_score)).toBeGreaterThanOrEqual(40);
    expect(String(inc.rule)).toMatch(/probe/);
    const blockedAt = Date.parse(`${String(inc.blocked_at).replace(" ", "T")}Z`);
    const expiresAt = Date.parse(`${String(inc.expires_at).replace(" ", "T")}Z`);
    expect(expiresAt - blockedAt).toBe(30 * 60_000);

    // Blocked now (applied in-process at once), for anonymous visitors only.
    expect(gate(req("/projects", IP), { limiter }).action).toBe("block");
    expect(gate(req("/projects", IP, true), { limiter }).action).toBe("pass");
    expect(gate(req("/projects", "203.0.113.51"), { limiter }).action).toBe("pass");

    // Expiry: the entry stops applying by itself.
    for (const e of globalThis.__vpBlocklist!.entries) e.expiresAt = Date.now() - 1;
    expect(gate(req("/projects", IP), { limiter }).action).toBe("pass");

    // Signals were reset by the block: one more probe alone does not re-block...
    probe(IP);
    await settle();
    expect(fake.blocks).toHaveLength(1);
    // ...repeating the behaviour does: a new 30-minute block, repeat #2.
    probe(IP);
    probe(IP);
    await settle();
    expect(fake.blocks).toHaveLength(2);
    expect(fake.blocks[1]).toMatchObject({ minutes: 30 });
    expect(fake.incidents[1]).toMatchObject({ repeat_number: 2 });
    expect(gate(req("/projects", IP), { limiter }).action).toBe("block");

    await flushSecurityEvents();
    const names = fake.events.map((p) => p[3]);
    expect(names.filter((n) => n === "block.auto")).toHaveLength(2);
  });

  it("uses the configured block length", async () => {
    useSettings([{ k: "auto_block_minutes", v: "45" }]);
    probe(IP);
    probe(IP);
    probe(IP);
    await settle();
    expect(fake.blocks[0]).toMatchObject({ minutes: 45 });
  });

  it("log-only mode records 'would block' and blocks nobody", async () => {
    useSettings([{ k: "auto_block_enabled", v: "0" }]);
    probe(IP);
    probe(IP);
    probe(IP);
    await settle();
    expect(fake.blocks).toHaveLength(0);
    await flushSecurityEvents();
    expect(fake.events.map((p) => p[3])).toContain("block.auto_would_block");
  });
});

describe("never auto-blocked", () => {
  it("a validated session (proxy context)", async () => {
    for (let i = 0; i < 5; i++) probe(IP, { validatedSession: true });
    await settle();
    expect(fake.blocks).toHaveLength(0);
  });

  it("a signed-in request seen by a route handler (signed x-vp-session marker)", async () => {
    markerHeaders.current = new Headers({ "x-vp-request-id": "req1", [SESSION_MARKER_HEADER]: sessionMarker("req1") });
    for (let i = 0; i < 3; i++) probe(IP, { validatedSession: undefined });
    await settle();
    expect(fake.blocks).toHaveLength(0);
    // A forged marker does not exempt.
    markerHeaders.current = new Headers({ "x-vp-request-id": "req2", [SESSION_MARKER_HEADER]: "forged" });
    resetRiskTrackerForTests();
    for (let i = 0; i < 3; i++) probe(IP, { validatedSession: undefined });
    await settle();
    expect(fake.blocks).toHaveLength(1);
  });

  it("loopback, unless the test-only setting is on outside production", async () => {
    for (let i = 0; i < 3; i++) probe("127.0.0.1");
    await settle();
    expect(fake.blocks).toHaveLength(0);
    useSettings([{ k: "auto_block_loopback", v: "1" }]);
    resetRiskTrackerForTests();
    for (let i = 0; i < 3; i++) probe("127.0.0.1");
    await settle();
    expect(fake.blocks).toHaveLength(1); // NODE_ENV=test
  });

  it("skip reasons", () => {
    const s = parseSettings([]);
    expect(autoBlockSkipReason("unknown", {}, s, false)).toBe("unknown address");
    expect(autoBlockSkipReason(IP, { validatedSession: true }, s, false)).toBe("signed-in session");
    expect(autoBlockSkipReason(IP, { verifiedCrawler: true }, s, false)).toBe("verified search crawler");
    expect(autoBlockSkipReason(IP, {}, s, true)).toBe("allowlisted");
    expect(autoBlockSkipReason("::1", {}, s, false)).toMatch(/loopback/);
    expect(autoBlockSkipReason(IP, {}, s, false)).toBeNull();
  });

  it("the loopback switch is ignored in production unless on the E2E server", () => {
    const on = { autoBlockLoopback: true };
    expect(loopbackBlockingAllowed(on, { NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBe(false);
    expect(loopbackBlockingAllowed(on, { NODE_ENV: "production", E2E_SERVER_MODE: "start" } as NodeJS.ProcessEnv)).toBe(true);
    expect(loopbackBlockingAllowed(on, { NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBe(true);
    expect(loopbackBlockingAllowed({ autoBlockLoopback: false }, { NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBe(false);
  });
});

describe("review 2026-11-24: keys, shared addresses, network caps, direct origin", () => {
  it("IPv6: rotating addresses inside one /64 collect signals together and the block covers the /64", async () => {
    const limiter = new SlidingWindowLimiter();
    probe("2001:db8:1:2::a");
    probe("2001:db8:1:2::b");
    probe("2001:db8:1:2:ffff::c");
    await settle();
    expect(fake.blocks).toHaveLength(1);
    expect(fake.blocks[0].ip).toBe("2001:db8:1:2::/64");
    expect(fake.incidents[0]).toMatchObject({ ip: "2001:db8:1:2:ffff::c" }); // incidents keep the full address
    expect(gate(req("/projects", "2001:db8:1:2::1234"), { limiter }).action).toBe("block");
    expect(gate(req("/projects", "2001:db8:1:3::1"), { limiter }).action).toBe("pass");
  });

  it("a shared address (many User-Agent families) is not blocked; a shared-address incident is recorded", async () => {
    for (let i = 0; i < 7; i++) recordActivity(IP, "/projects", `Mozilla/5.0 (Device${"x".repeat(i + 1)}) Browser${"y".repeat(i + 1)}`, null);
    probe(IP);
    probe(IP);
    probe(IP);
    await settle();
    expect(fake.blocks).toHaveLength(0);
    expect(fake.incidents).toHaveLength(1);
    expect(fake.incidents[0]).toMatchObject({ ip: IP, rule: SHARED_ADDRESS_RULE, block_id: null });
  });

  it(`past ${AUTO_BLOCKS_PER_NETWORK} active blocks in one /24 the next block covers the network`, async () => {
    for (let n = 1; n <= AUTO_BLOCKS_PER_NETWORK; n++) {
      const ip = `198.51.100.${n}`;
      for (let i = 0; i < 3; i++) probe(ip);
      await settle();
    }
    expect(fake.blocks).toHaveLength(AUTO_BLOCKS_PER_NETWORK);
    for (let i = 0; i < 3; i++) probe("198.51.100.200");
    await settle();
    expect(fake.blocks.at(-1)!.ip).toBe("198.51.100.0/24");
  });

  it("production on a direct origin (TRUSTED_PROXY unset) never auto-blocks; a DNS-verified crawler address is skipped", () => {
    const s = parseSettings([]);
    const env = { ...process.env };
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      delete process.env.E2E_SERVER_MODE;
      delete process.env.TRUSTED_PROXY;
      delete process.env.VERCEL;
      expect(autoBlockSkipReason(IP, {}, s, false)).toMatch(/TRUSTED_PROXY not set/);
      process.env.TRUSTED_PROXY = "loopback";
      expect(autoBlockSkipReason(IP, {}, s, false)).toBeNull();
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = env.NODE_ENV;
      if (env.TRUSTED_PROXY === undefined) delete process.env.TRUSTED_PROXY;
      else process.env.TRUSTED_PROXY = env.TRUSTED_PROXY;
      if (env.E2E_SERVER_MODE !== undefined) process.env.E2E_SERVER_MODE = env.E2E_SERVER_MODE;
    }
    globalThis.__vpCrawlerCache = new Map([["googlebot|66.249.66.1", { status: "verified", at: Date.now() }]]);
    expect(autoBlockSkipReason("66.249.66.1", {}, s, false)).toBe("address verified as a search crawler");
    globalThis.__vpCrawlerCache = undefined;
  });
});
