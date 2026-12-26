import { describe, expect, it } from "vitest";
import { validateIpRule, validateSettingsForm } from "./admin";
import { DEFAULT_SETTINGS, parseSettings, SETTING_SPECS, validateSetting } from "./settings";

const ok = { kind: "block" as const, minutes: 60, reason: "Scraping project cards" };

describe("validateIpRule", () => {
  it("accepts a single address and a /24", () => {
    expect(validateIpRule({ ...ok, ipOrCidr: "203.0.113.7" }, "198.51.100.1")).toMatchObject({ ok: true, rule: { cidrText: "203.0.113.7", single: true } });
    expect(validateIpRule({ ...ok, ipOrCidr: "203.0.113.0/24" }, "198.51.100.1")).toMatchObject({ ok: true, rule: { single: false } });
  });
  it("refuses a block that covers the admin's own address", () => {
    const r = validateIpRule({ ...ok, ipOrCidr: "198.51.100.0/24" }, "198.51.100.1");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/your own/);
    // allowlisting your own range is fine
    expect(validateIpRule({ ...ok, kind: "allow", ipOrCidr: "198.51.100.0/24" }, "198.51.100.1").ok).toBe(true);
  });
  it("refuses loopback blocks, too-broad ranges, bad input and missing reasons", () => {
    expect(validateIpRule({ ...ok, ipOrCidr: "127.0.0.1" }, "198.51.100.1").ok).toBe(false);
    expect(validateIpRule({ ...ok, ipOrCidr: "::1" }, "198.51.100.1").ok).toBe(false);
    expect(validateIpRule({ ...ok, ipOrCidr: "10.0.0.0/8" }, "198.51.100.1").ok).toBe(false);
    expect(validateIpRule({ ...ok, ipOrCidr: "2001:db8::/16" }, "198.51.100.1").ok).toBe(false);
    expect(validateIpRule({ ...ok, ipOrCidr: "not-an-ip" }, "198.51.100.1").ok).toBe(false);
    expect(validateIpRule({ ...ok, ipOrCidr: "203.0.113.7", reason: "x" }, "198.51.100.1").ok).toBe(false);
    expect(validateIpRule({ ...ok, ipOrCidr: "203.0.113.7", minutes: 7 }, "198.51.100.1").ok).toBe(false);
  });
});

describe("settings", () => {
  it("defaults to auto-blocking ON with 30-minute blocks; loopback blocking is off", () => {
    expect(DEFAULT_SETTINGS.autoBlockEnabled).toBe(true);
    expect(DEFAULT_SETTINGS.autoBlockMinutes).toBe(30);
    expect(DEFAULT_SETTINGS.autoBlockLoopback).toBe(false);
    expect(DEFAULT_SETTINGS.eventsRetentionDays).toBe(90);
    expect(parseSettings([{ k: "auto_block_enabled", v: "0" }]).autoBlockEnabled).toBe(false);
  });
  it("ignores invalid stored values", () => {
    const s = parseSettings([{ k: "page_per_min", v: "abc" }, { k: "risk_block_score", v: "5" }, { k: "auto_block_minutes", v: "0" }, { k: "block_base_minutes", v: "15" }, { k: "unknown", v: "1" }]);
    expect(s.pagePerMin).toBe(120);
    expect(s.riskBlockScore).toBe(80);
    expect(s.autoBlockMinutes).toBe(30);
  });
  it("validates ranges and returns only changes", () => {
    const current = Object.fromEntries(SETTING_SPECS.map((x) => [x.key, x.def]));
    expect(validateSetting("page_per_min", "1")).toBeNull();
    expect(validateSetting("page_per_min", "-5")).toBeNull();
    expect(validateSettingsForm({ page_per_min: "200", api_per_min: "300" }, current)).toEqual({ ok: true, changes: { page_per_min: 200 } });
    expect(validateSettingsForm({ page_per_min: "99999999" }, current).ok).toBe(false);
    expect(validateSettingsForm({ auto_block_minutes: "45" }, current)).toEqual({ ok: true, changes: { auto_block_minutes: 45 } });
    expect(validateSettingsForm({ auto_block_minutes: "2000" }, current).ok).toBe(false);
  });
});
