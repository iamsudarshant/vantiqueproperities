import { describe, expect, it } from "vitest";
import {
  distinctUaFamilies, groupOffenders, groupOffendersBy, incidentValues, SHARED_ADDRESS_RULE, uaFingerprint, type ActiveRuleRow, type IncidentRow,
} from "./incidents";

const NOW = Date.parse("2026-11-24T10:00:00Z");
const CHROME = (v: string) => `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${v} Safari/537.36`;

let nextId = 1;
function inc(ip: string, blockedAt: string, extra: Partial<IncidentRow> = {}): IncidentRow {
  const ua = extra.user_agents_json ? undefined : CHROME("131.0.1");
  return {
    id: nextId++, block_id: null, ip, network: null, ua_fingerprint: uaFingerprint(ua), user_agents_json: JSON.stringify([{ ua, count: 3 }]),
    paths_json: JSON.stringify([{ path: "/wp-login.php", count: 3 }]), request_count: 10, window_seconds: 60, rule: "3 probe request(s)",
    reasons_json: JSON.stringify(["3 probe request(s) (+45)"]), risk_score: 85, first_seen_at: blockedAt, last_seen_at: blockedAt,
    blocked_at: blockedAt, expires_at: null, repeat_number: 1, country: null, ip_source: "xff-direct", block_revoked_at: null, revoked_by_label: null,
    ...extra,
  };
}
const rule = (id: number, ip_or_cidr: string, kind: "block" | "allow", expires_at: string | null, source = "auto"): ActiveRuleRow => ({ id, ip_or_cidr, kind, source, expires_at });

describe("uaFingerprint", () => {
  it("is stable across version bumps and differs between families", () => {
    expect(uaFingerprint(CHROME("131.0.1"))).toBe(uaFingerprint(CHROME("132.4.7")));
    expect(uaFingerprint(CHROME("131.0.1"))).not.toBe(uaFingerprint("python-requests/2.31.0"));
    expect(uaFingerprint(null)).toBe(uaFingerprint(""));
    expect(uaFingerprint("curl/8.4.0")).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("incidentValues", () => {
  it("captures paths, user agents, request window, repeat number and expiry", () => {
    const v = incidentValues({
      ip: "203.0.113.50", ipHash: "h", ipSource: "xff-direct", rule: "3 probe request(s)", reasons: ["3 probe request(s) (+45)"], score: 45,
      minutes: 30, repeat: 2, blockId: 9, now: NOW,
      activity: { firstSeen: NOW - 120_000, lastSeen: NOW - 1000, requests: 12, paths: [{ path: "/a", count: 9 }, { path: "/wp-login.php", count: 3 }], userAgents: [{ ua: "curl/8.4.0", count: 12 }], country: "IN" },
    });
    expect(v).toMatchObject({
      ip: "203.0.113.50", network: "203.0.113.0/24", request_count: 12, window_seconds: 119, repeat_number: 2, block_id: 9, country: "IN",
      blocked_at: "2026-11-24 10:00:00", expires_at: "2026-11-24 10:30:00", ua_fingerprint: uaFingerprint("curl/8.4.0"),
    });
    expect(JSON.parse(v.paths_json)).toEqual([{ path: "/a", count: 9 }, { path: "/wp-login.php", count: 3 }]);
  });
  it("sanitises control characters in stored strings", () => {
    const v = incidentValues({
      ip: "203.0.113.50", ipHash: null, ipSource: null, rule: "x\r\ny", reasons: [], score: 1, minutes: 30, repeat: 1, blockId: null, now: NOW,
      activity: { firstSeen: NOW, lastSeen: NOW, requests: 1, paths: [{ path: "/a\nb", count: 1 }], userAgents: [{ ua: "evil\r\nua", count: 1 }], country: "<x>" },
    });
    expect(v.rule).toBe("x  y");
    expect(v.paths_json).not.toMatch(/\\n/);
    expect(v.country).toBeNull();
  });
});

describe("groupOffenders", () => {
  it("one row per IP with status, time left, repeat count and newest incident first", () => {
    const incidents = [
      inc("203.0.113.50", "2026-11-24 08:00:00", { repeat_number: 1 }),
      inc("203.0.113.50", "2026-11-24 09:50:00", { repeat_number: 2, risk_score: 95 }),
      inc("203.0.113.51", "2026-11-24 07:00:00"),
      inc("198.51.100.9", "2026-11-23 07:00:00"),
      inc("192.0.2.1", "2026-11-23 06:00:00"),
    ];
    const rules = [
      rule(1, "203.0.113.50", "block", "2026-11-24 10:20:00"),
      rule(2, "198.51.100.9", "block", null, "manual"),
      rule(3, "192.0.2.1", "allow", null, "manual"),
      rule(4, "192.0.2.1", "block", "2026-11-24 10:20:00"),
    ];
    const out = groupOffenders(incidents, rules, NOW);
    expect(out.map((o) => o.ip)).toEqual(["203.0.113.50", "198.51.100.9", "203.0.113.51", "192.0.2.1"]); // blocked first, then latest
    const a = out[0];
    expect(a).toMatchObject({ totalBlocks: 2, status: "blocked", remainingMinutes: 20, activeRuleId: 1, activeRuleSource: "auto", maxScore: 95, lastOffenceAt: "2026-11-24 09:50:00", firstOffenceAt: "2026-11-24 08:00:00", network: "203.0.113.0/24", totalRequests: 20 });
    expect(a.incidents.map((i) => i.repeat_number)).toEqual([2, 1]);
    expect(out[1]).toMatchObject({ status: "blocked_permanently", remainingMinutes: null, activeRuleSource: "manual" });
    expect(out[2]).toMatchObject({ status: "not_blocked", activeRuleId: null });
    expect(out[3]).toMatchObject({ status: "allowlisted" }); // allow wins over a block
  });
  it("an expired block is not blocked; a covering range counts", () => {
    const out = groupOffenders([inc("203.0.113.50", "2026-11-24 08:00:00"), inc("203.0.113.60", "2026-11-24 08:00:00")], [
      rule(1, "203.0.113.50", "block", "2026-11-24 09:00:00"),
      rule(2, "203.0.113.0/24", "block", null, "manual"),
    ], NOW);
    expect(out.every((o) => o.status === "blocked_permanently")).toBe(true);
    expect(groupOffenders([inc("203.0.113.50", "2026-11-24 08:00:00")], [rule(1, "203.0.113.50", "block", "2026-11-24 09:00:00")], NOW)[0].status).toBe("not_blocked");
  });
  it("counts peers in the same /24 and with the same User-Agent fingerprint", () => {
    const bot = "python-requests/2.31.0";
    const botRow = (ip: string) => inc(ip, "2026-11-24 08:00:00", { ua_fingerprint: uaFingerprint(bot), user_agents_json: JSON.stringify([{ ua: bot, count: 50 }]) });
    const out = groupOffenders([botRow("203.0.113.1"), botRow("203.0.113.2"), botRow("198.51.100.3"), inc("203.0.113.4", "2026-11-24 08:00:00")], [], NOW);
    const by = Object.fromEntries(out.map((o) => [o.ip, o]));
    expect(by["203.0.113.1"]).toMatchObject({ networkPeers: 2, uaPeers: 2 });
    expect(by["198.51.100.3"]).toMatchObject({ networkPeers: 0, uaPeers: 2 });
    expect(by["203.0.113.4"]).toMatchObject({ networkPeers: 2, uaPeers: 0 });

    const nets = groupOffendersBy(out, "network");
    expect(nets[0]).toMatchObject({ key: "203.0.113.0/24", totalBlocks: 3 });
    expect(nets[0].offenders.map((o) => o.ip).sort()).toEqual(["203.0.113.1", "203.0.113.2", "203.0.113.4"]);
    const uas = groupOffendersBy(out, "ua");
    expect(uas[0]).toMatchObject({ key: uaFingerprint(bot), label: bot });
    expect(uas[0].offenders).toHaveLength(3);
  });
});

describe("shared addresses (carrier NAT, review 2026-11-24)", () => {
  it("counts User-Agent families (versions collapsed, overflow bucket = one more)", () => {
    expect(distinctUaFamilies([{ ua: CHROME("131.0.1") }, { ua: CHROME("132.0.9") }])).toBe(1);
    expect(distinctUaFamilies([{ ua: CHROME("131") }, { ua: "curl/8.0" }, { ua: "(other user-agents)" }])).toBe(3);
  });
  it("marks an offender as shared and does not count a shared-address record as a block", () => {
    const uas = JSON.stringify(Array.from({ length: 7 }, (_, i) => ({ ua: `Agent${"z".repeat(i + 1)}`, count: 1 })));
    const rows = [
      inc("100.64.0.9", "2026-11-24 09:00:00", { rule: SHARED_ADDRESS_RULE, user_agents_json: uas }),
      inc("100.64.0.9", "2026-11-24 08:00:00", { block_id: 4 }),
      inc("203.0.113.1", "2026-11-24 08:00:00"),
    ];
    const out = groupOffenders(rows, [], NOW);
    const shared = out.find((o) => o.ip === "100.64.0.9")!;
    expect(shared).toMatchObject({ sharedAddress: true, totalBlocks: 1, distinctUserAgents: 7 });
    expect(out.find((o) => o.ip === "203.0.113.1")).toMatchObject({ sharedAddress: false, totalBlocks: 1 });
  });
});
