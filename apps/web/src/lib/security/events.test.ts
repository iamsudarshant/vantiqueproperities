import { beforeEach, describe, expect, it } from "vitest";
import { buildEventRow, hashIp, resetEventStateForTests, sanitizeDetail, sanitizeLogString } from "./events";

beforeEach(() => {
  process.env.AUTH_SECRET = "test-secret-test-secret-test-secret-123";
  resetEventStateForTests();
});

describe("sanitising", () => {
  it("strips CR/LF and control characters (log injection) and truncates", () => {
    expect(sanitizeLogString("a\r\nFAKE ENTRY\u0000b")).toBe("a  FAKE ENTRY b");
    expect(sanitizeLogString("x".repeat(500), 10)).toHaveLength(10);
  });
  it("redacts secret-looking and personal keys", () => {
    const d = sanitizeDetail({ password: "p", mpin: "123456", otp_code: "1", token: "t", email: "a@b.c", phone: "+91", reason: "wrong_mpin", nested: { cookie: "c", ok: 1 } }) as Record<string, unknown>;
    expect(d).toMatchObject({ password: "[redacted]", mpin: "[redacted]", otp_code: "[redacted]", token: "[redacted]", email: "[redacted]", phone: "[redacted]", reason: "wrong_mpin" });
    expect(d.nested).toEqual({ cookie: "[redacted]", ok: 1 });
  });
});

describe("buildEventRow", () => {
  it("stores a keyed hash and a coarse prefix, never the raw IP", () => {
    const row = buildEventRow({ category: "rate_limit", severity: "low", event: "rate_limit.page", ip: "203.0.113.7", route: "/projects", ua: "curl/8" })!;
    expect(row).not.toBeNull();
    expect(row[4]).toBe(hashIp("203.0.113.7"));
    expect(row[4]).toMatch(/^[0-9a-f]{64}$/);
    expect(row[5]).toBe("203.0.113.0/24");
    expect(JSON.stringify(row)).not.toContain("203.0.113.7");
  });
  it("de-duplicates the same event/IP/route within a minute and counts the repeats", () => {
    const e = { category: "rate_limit" as const, event: "rate_limit.page", ip: "203.0.113.7", route: "/x" };
    const t = 1_000_000;
    expect(buildEventRow(e, t)).not.toBeNull();
    expect(buildEventRow(e, t + 1000)).toBeNull();
    expect(buildEventRow(e, t + 2000)).toBeNull();
    const next = buildEventRow(e, t + 61_000)!;
    expect(JSON.parse(next[9]!)).toEqual({ suppressed: 2 });
    expect(buildEventRow({ ...e, always: true }, t + 61_500)).not.toBeNull();
  });
  it("normalises unknown categories, severities and event names", () => {
    const row = buildEventRow({ category: "nope" as never, severity: "extreme" as never, event: "bad event\nname<script>", always: true })!;
    expect(row[1]).toBe("system");
    expect(row[2]).toBe("info");
    expect(row[3]).toMatch(/^[\w.:-]+$/);
  });
});
