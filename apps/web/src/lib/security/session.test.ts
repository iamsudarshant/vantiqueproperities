import { beforeEach, describe, expect, it, vi } from "vitest";
import { keyedHash } from "../crypto";
import { hasSessionMarker, resetSessionCacheForTests, SESSION_MARKER_HEADER, sessionMarker, validateSession, type SessionLookup } from "./session";

const SECRET = "unit-test-secret-0123456789abcdef";
const TOKEN = "A".repeat(43); // randomToken(32) shape
const OTHER = "B".repeat(43);

function fakeDb(valid: Record<string, { id: number; role: string }>) {
  const calls: string[] = [];
  const lookup: SessionLookup = async (hash) => {
    calls.push(hash);
    return valid[hash] ?? null;
  };
  return { calls, lookup };
}

beforeEach(() => resetSessionCacheForTests());

describe("validateSession (proxy exemption for signed-in visitors)", () => {
  it("accepts a live session and caches it", async () => {
    const db = fakeDb({ [keyedHash(TOKEN, SECRET)]: { id: 7, role: "user" } });
    const r = await validateSession(TOKEN, "198.51.100.4", { lookup: db.lookup, secret: SECRET });
    expect(r).toMatchObject({ valid: true, role: "user", userId: 7 });
    const again = await validateSession(TOKEN, "198.51.100.4", { lookup: db.lookup, secret: SECRET });
    expect(again).toMatchObject({ valid: true, cached: true });
    expect(db.calls).toHaveLength(1);
  });

  it("rejects a forged or unknown cookie (no exemption) and caches the miss", async () => {
    const db = fakeDb({});
    expect((await validateSession(OTHER, "198.51.100.4", { lookup: db.lookup, secret: SECRET })).valid).toBe(false);
    expect((await validateSession(OTHER, "198.51.100.4", { lookup: db.lookup, secret: SECRET })).valid).toBe(false);
    expect(db.calls).toHaveLength(1);
  });

  it("rejects malformed cookies without a database query", async () => {
    const db = fakeDb({});
    for (const bad of ["x", "", "a b c", "'; DROP TABLE sessions; --", "A".repeat(200)]) {
      expect((await validateSession(bad, "198.51.100.4", { lookup: db.lookup, secret: SECRET })).valid).toBe(false);
    }
    expect(db.calls).toHaveLength(0);
  });

  it("budgets cache misses per IP so random cookies cannot load the database", async () => {
    const db = fakeDb({});
    for (let i = 0; i < 60; i++) {
      const token = `${String(i).padStart(4, "0")}${"C".repeat(39)}`;
      expect((await validateSession(token, "203.0.113.50", { lookup: db.lookup, secret: SECRET })).valid).toBe(false);
    }
    expect(db.calls.length).toBe(30);
    // another address has its own budget
    await validateSession(`zz${"D".repeat(41)}`, "203.0.113.51", { lookup: db.lookup, secret: SECRET });
    expect(db.calls.length).toBe(31);
  });

  it("treats a lookup error or timeout as anonymous, never as valid", async () => {
    const failing: SessionLookup = async () => { throw new Error("db down"); };
    expect(await validateSession(TOKEN, "198.51.100.4", { lookup: failing, secret: SECRET })).toMatchObject({ valid: false, reason: "lookup failed" });
    resetSessionCacheForTests();
    const hanging: SessionLookup = () => new Promise(() => {});
    expect(await validateSession(TOKEN, "198.51.100.4", { lookup: hanging, secret: SECRET, timeoutMs: 20 })).toMatchObject({ valid: false });
  });

  it("shares one query between concurrent checks of the same token", async () => {
    const lookup = vi.fn<SessionLookup>(async () => ({ id: 1, role: "admin" }));
    const rs = await Promise.all(Array.from({ length: 10 }, () => validateSession(TOKEN, "198.51.100.4", { lookup, secret: SECRET })));
    expect(rs.every((r) => r.valid)).toBe(true);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("needs AUTH_SECRET", async () => {
    const db = fakeDb({});
    expect((await validateSession(TOKEN, "198.51.100.4", { lookup: db.lookup, secret: "" })).valid).toBe(false);
    expect(db.calls).toHaveLength(0);
  });
});

describe("session marker header", () => {
  it("is bound to the request id and cannot be forged", () => {
    const ok = new Headers({ "x-vp-request-id": "abc123", [SESSION_MARKER_HEADER]: sessionMarker("abc123") });
    expect(hasSessionMarker(ok)).toBe(true);
    expect(hasSessionMarker(new Headers({ "x-vp-request-id": "other", [SESSION_MARKER_HEADER]: sessionMarker("abc123") }))).toBe(false);
    expect(hasSessionMarker(new Headers({ "x-vp-request-id": "abc123", [SESSION_MARKER_HEADER]: "1" }))).toBe(false);
    expect(hasSessionMarker(new Headers({ "x-vp-request-id": "abc123" }))).toBe(false);
  });
});
