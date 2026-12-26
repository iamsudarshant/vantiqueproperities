import { describe, expect, it } from "vitest";
import {
  ACTIVE_STAGES, allowedTargets, checkTransition, daysSince, ENQUIRY_STATUSES, isStage, STAGES, stageForStatus, statusForStage, type Stage,
} from "./pipeline";

const ok = (from: Stage, to: Stage, role: "agent" | "editor" | "admin" = "agent") => checkTransition(from, to, role).ok;

describe("checkTransition (owner decision 5)", () => {
  it("allows forward moves, including skips", () => {
    expect(ok("new_lead", "contacted")).toBe(true);
    expect(ok("new_lead", "site_visit")).toBe(true);
    expect(ok("contacted", "closing")).toBe(true);
    expect(ok("new_lead", "won")).toBe(true);
  });

  it("allows moving back exactly one stage", () => {
    expect(ok("contacted", "new_lead")).toBe(true);
    expect(ok("closing", "negotiation")).toBe(true);
    const r = checkTransition("closing", "follow_up", "admin");
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(/back only one stage/);
    expect(ok("site_visit", "new_lead", "admin")).toBe(false);
  });

  it("allows Lost and On hold from every active stage", () => {
    for (const s of ACTIVE_STAGES) {
      expect(ok(s, "lost")).toBe(true);
      expect(ok(s, "on_hold")).toBe(true);
    }
  });

  it("resumes On hold into any active stage or Won", () => {
    for (const s of ACTIVE_STAGES) expect(ok("on_hold", s)).toBe(true);
    expect(ok("on_hold", "won")).toBe(true);
    expect(ok("on_hold", "lost")).toBe(true);
  });

  it("only admins reopen Won or Lost", () => {
    for (const from of ["won", "lost"] as const) {
      for (const to of STAGES.filter((s) => s !== from)) {
        expect(ok(from, to, "agent")).toBe(false);
        expect(ok(from, to, "editor")).toBe(false);
        expect(ok(from, to, "admin")).toBe(true);
      }
    }
    const r = checkTransition("won", "closing", "editor");
    expect(!r.ok && r.reason).toMatch(/Only an administrator/);
  });

  it("rejects no-op moves, unknown stages and non-staff", () => {
    expect(ok("contacted", "contacted", "admin")).toBe(false);
    expect(checkTransition("contacted", "bogus" as Stage, "admin").ok).toBe(false);
    expect(checkTransition("new_lead", "contacted", "user").ok).toBe(false);
  });

  it("allowedTargets lists exactly the valid moves", () => {
    expect(allowedTargets("follow_up", "agent")).toEqual(["contacted", "site_visit", "negotiation", "closing", "won", "lost", "on_hold"]);
    expect(allowedTargets("won", "agent")).toEqual([]);
    expect(allowedTargets("lost", "admin")).toHaveLength(STAGES.length - 1);
  });
});

describe("status <-> stage sync (032 backfill rules)", () => {
  it("maps legacy statuses to stages", () => {
    expect(ENQUIRY_STATUSES.map(stageForStatus)).toEqual(["new_lead", "contacted", "follow_up", "site_visit", "won", "lost", "lost"]);
  });
  it("keeps status in sync from stage", () => {
    expect(statusForStage("follow_up")).toBe("qualified");
    expect(statusForStage("negotiation")).toBe("qualified");
    expect(statusForStage("closing")).toBe("qualified");
    expect(statusForStage("on_hold")).toBe("contacted");
    expect(statusForStage("site_visit")).toBe("visit");
    expect(statusForStage("lost")).toBe("lost");
    expect(statusForStage("lost", "spam")).toBe("spam");
    expect(statusForStage("won", "spam")).toBe("won");
  });
  it("every stage maps to a valid status", () => {
    for (const s of STAGES) expect(ENQUIRY_STATUSES).toContain(statusForStage(s));
  });
  it("isStage guards input", () => {
    expect(isStage("won")).toBe(true);
    expect(isStage("visit")).toBe(false);
    expect(isStage(3)).toBe(false);
  });
});

describe("daysSince", () => {
  it("counts whole UTC days from a MySQL datetime string", () => {
    const now = new Date("2026-11-23T12:00:00Z");
    expect(daysSince("2026-11-20 13:00:00", now)).toBe(2);
    expect(daysSince("2026-11-23 11:00:00", now)).toBe(0);
    expect(daysSince(null, now)).toBeNull();
    expect(daysSince("not a date", now)).toBeNull();
  });
});

describe("options: IST times, rupees, ID-number guard", async () => {
  const o = await import("./options");
  it("converts IST datetime-local values to UTC and back", () => {
    expect(o.istLocalToUtcSql("2026-11-23T15:30")).toBe("2026-11-23 10:00:00");
    expect(o.istLocalToUtcSql("2026-11-23T02:00")).toBe("2026-11-22 20:30:00");
    expect(o.utcSqlToIstLocal("2026-11-22 20:30:00")).toBe("2026-11-23T02:00");
    for (const bad of ["", "2026-02-30T10:00", "2026-11-23", "2026-11-23T25:00", "x", null]) expect(o.istLocalToUtcSql(bad)).toBeNull();
  });
  it("formats in IST and computes IST day bounds", () => {
    expect(o.formatIst("2026-11-23 10:00:00")).toMatch(/23 Nov 2026.*3:30.*pm IST/i);
    expect(o.formatIst(null)).toBe("–");
    expect(o.formatDay("2026-02-01")).toMatch(/1 Feb 2026/);
    expect(o.istToday(new Date("2026-11-23T20:00:00Z"))).toBe("2026-11-24");
    expect(o.istDayBoundsUtc(new Date("2026-11-23T20:00:00Z"))).toEqual({ start: "2026-11-23 18:30:00", end: "2026-11-24 18:30:00" });
    expect(o.isPastUtc("2020-01-01 00:00:00")).toBe(true);
    expect(o.isPastUtc("2999-01-01 00:00:00")).toBe(false);
    expect(o.isPastUtc(null)).toBe(false);
  });
  it("parses rupee amounts in Indian notation", () => {
    expect(o.parseRupees("85,00,000")).toBe(8_500_000);
    expect(o.parseRupees("₹ 85 L")).toBe(8_500_000);
    expect(o.parseRupees("1.2 Cr")).toBe(12_000_000);
    expect(o.parseRupees("4500000")).toBe(4_500_000);
    for (const bad of ["", "abc", "-5", "0", "1e3"]) expect(o.parseRupees(bad)).toBeNull();
  });
  it("refuses notes that look like PAN or Aadhaar numbers", () => {
    expect(o.looksLikeIdNumber("PAN ABCDE1234F received")).toBe(true);
    expect(o.looksLikeIdNumber("aadhaar 1234 5678 9012")).toBe(true);
    expect(o.looksLikeIdNumber("Submitted on 12 Nov, copy verified")).toBe(false);
    expect(o.looksLikeIdNumber(null)).toBe(false);
  });
});
