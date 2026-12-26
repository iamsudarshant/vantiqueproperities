import { describe, expect, it } from "vitest";
import { activeAutoBlocksIn, evaluateBlocklist, evaluateIndex, indexEntries, rowToEntry, utcDateTimeToMs, type BlockEntry } from "./blocklist";
import { parseCidr } from "./ip";

const NOW = Date.parse("2026-11-23T10:00:00Z");
const e = (id: number, cidr: string, kind: "block" | "allow", expiresAt: number | null = null): BlockEntry => ({
  id, cidr: parseCidr(cidr)!, kind, source: "manual", expiresAt,
});

describe("evaluateBlocklist", () => {
  it("blocks a listed address and a range member", () => {
    const list = [e(1, "203.0.113.7", "block"), e(2, "198.51.100.0/24", "block")];
    expect(evaluateBlocklist(list, "203.0.113.7", NOW)).toMatchObject({ action: "block", entry: { id: 1 } });
    expect(evaluateBlocklist(list, "198.51.100.99", NOW)).toMatchObject({ action: "block", entry: { id: 2 } });
    expect(evaluateBlocklist(list, "192.0.2.1", NOW).action).toBe("none");
  });
  it("lets allow override block regardless of order", () => {
    const list = [e(1, "198.51.100.0/24", "block"), e(2, "198.51.100.5", "allow")];
    expect(evaluateBlocklist(list, "198.51.100.5", NOW)).toMatchObject({ action: "allow", entry: { id: 2 } });
    expect(evaluateBlocklist([...list].reverse(), "198.51.100.5", NOW).action).toBe("allow");
    expect(evaluateBlocklist(list, "198.51.100.6", NOW).action).toBe("block");
  });
  it("ignores expired entries (expiry is checked on every lookup)", () => {
    const list = [e(1, "203.0.113.7", "block", NOW - 1), e(2, "203.0.113.8", "block", NOW + 60_000)];
    expect(evaluateBlocklist(list, "203.0.113.7", NOW).action).toBe("none");
    expect(evaluateBlocklist(list, "203.0.113.8", NOW).action).toBe("block");
    expect(evaluateBlocklist(list, "203.0.113.8", NOW + 60_001).action).toBe("none");
  });
  it("an expired allow no longer overrides a block", () => {
    const list = [e(1, "203.0.113.0/24", "block"), e(2, "203.0.113.7", "allow", NOW - 1)];
    expect(evaluateBlocklist(list, "203.0.113.7", NOW).action).toBe("block");
  });
  it("matches IPv6 and v4-mapped forms", () => {
    const list = [e(1, "2001:db8::/32", "block"), e(2, "203.0.113.7", "block")];
    expect(evaluateBlocklist(list, "2001:db8:1::1", NOW).action).toBe("block");
    expect(evaluateBlocklist(list, "::ffff:203.0.113.7", NOW).action).toBe("block");
    expect(evaluateBlocklist(list, "unknown", NOW).action).toBe("none");
  });
});

describe("row parsing", () => {
  it("reads DB rows and UTC DATETIME strings", () => {
    expect(utcDateTimeToMs("2026-11-23 10:00:00")).toBe(NOW);
    expect(utcDateTimeToMs(null)).toBeNull();
    expect(rowToEntry({ id: 3, ip_or_cidr: "203.0.113.0/24", kind: "block", source: "auto", expires_at: "2026-11-23 10:00:00" })).toMatchObject({ id: 3, kind: "block", source: "auto", expiresAt: NOW });
    expect(rowToEntry({ id: 4, ip_or_cidr: "garbage", kind: "block", source: "manual", expires_at: null })).toBeNull();
  });
});

describe("indexed lookup and manual-first (review 2026-11-24)", () => {
  const auto = (id: number, cidr: string): BlockEntry => ({ id, cidr: parseCidr(cidr)!, kind: "block", source: "auto", expiresAt: NOW + 60_000 });
  it("gives the same answer as a full scan, for any IPv6 spelling", () => {
    const list = [auto(1, "203.0.113.7"), e(2, "198.51.100.0/24", "block"), e(3, "198.51.100.5", "allow"), auto(4, "2001:db8::1"), auto(5, "2001:db8:1:2::/64")];
    const idx = indexEntries(list);
    expect(idx.exact.size).toBe(3);
    expect(idx.ranges).toHaveLength(2);
    for (const ip of ["203.0.113.7", "203.0.113.8", "198.51.100.5", "198.51.100.6", "2001:0db8:0:0::1", "2001:db8:1:2::99", "unknown"]) {
      expect(evaluateIndex(idx, ip, NOW)).toEqual(evaluateBlocklist(list, ip, NOW));
    }
    expect(evaluateIndex(idx, "2001:0db8:0:0::1", NOW).action).toBe("block");
  });
  it("reports a manual block before an automatic one covering the same address", () => {
    const list = [auto(1, "198.51.100.9"), e(2, "198.51.100.0/24", "block")];
    expect(evaluateBlocklist(list, "198.51.100.9", NOW).entry).toMatchObject({ id: 2, source: "manual" });
  });
  it("counts active automatic blocks inside a network", () => {
    globalThis.__vpBlocklist = { entries: [auto(1, "198.51.100.1"), auto(2, "198.51.100.2"), e(3, "198.51.100.3", "block"), auto(4, "192.0.2.1")], loadedAt: Date.now() + 3_600_000, loading: null, ok: true };
    expect(activeAutoBlocksIn(parseCidr("198.51.100.0/24")!, NOW)).toBe(2);
    globalThis.__vpBlocklist = undefined;
  });
});
