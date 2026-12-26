import { describe, expect, it } from "vitest";
import {
  diffRow, isInMmrScope, normalizeKey, normalizeRow, parseMahareraCsv, projectSlug, rollupStatus, slugify,
  type RawRow,
} from "./maharera";

const HEADER =
  "rera_id,project_name,promoter_name,project_type,status,district,taluka,pincode,registration_date,original_completion,proposed_completion,total_units,as_of";

// Rows below are copied verbatim from the AskRera CSV (as of 2026-11-14) - real records, not fabricated.
const REAL_ROWS = [
  "P49700011929,BHANUDHAN PLAZA,SHAH ENTERPRISES,Others,lapsed,Nandurbar,Nandurbar,425412,2017-09-01,2023-12-30,2023-12-30,57,2026-11-14",
  "P51800028086,72 WEST,SHETH DEVELOPERS PRIVATE LIMITED,Residential / Group Housing,ongoing_extended,Mumbai Suburban,Andheri,400053,2021-01-31,2026-06-30,2027-02-28,101,2026-11-14",
];

function raw(overrides: Partial<RawRow> = {}): RawRow {
  return {
    rera_id: "P51700012345", project_name: "TEST NAME", promoter_name: "X LTD", project_type: "Residential / Group Housing",
    status: "ongoing", district: "Thane", taluka: "Thane", pincode: "400601", registration_date: "2020-01-01",
    original_completion: "2025-01-01", proposed_completion: "2027-01-01", total_units: "100", as_of: "2026-11-14",
    ...overrides,
  };
}

describe("isInMmrScope", () => {
  it("includes the four full districts and Raigad MMR talukas only", () => {
    expect(isInMmrScope("Mumbai City", "Ward E")).toBe(true);
    expect(isInMmrScope("Palghar", "Vasai")).toBe(true);
    expect(isInMmrScope("Raigarh", "Panvel")).toBe(true);
    expect(isInMmrScope("Raigarh", "Alibag")).toBe(true);
    expect(isInMmrScope("Raigarh", "Mahad")).toBe(false);
    expect(isInMmrScope("Pune", "Haveli")).toBe(false);
  });
});

describe("normalizeRow", () => {
  it("maps type/status and keeps blanks as null (never invents values)", () => {
    const n = normalizeRow(raw({ total_units: "", promoter_name: "" }), 2);
    if ("error" in n) throw new Error("unexpected");
    expect(n.projectType).toBe("residential");
    expect(n.totalUnits).toBeNull();
    expect(n.promoterName).toBeNull();
    expect(n.qaFlags).toContain("missing_promoter");
  });
  it("flags ongoing projects whose completion date has passed", () => {
    const n = normalizeRow(raw({ proposed_completion: "2026-01-31" }), 2);
    if ("error" in n) throw new Error("unexpected");
    expect(n.qaFlags).toContain("completion_date_passed");
  });
  it("flags registry inconsistencies seen in the Phase 0 audit", () => {
    const n = normalizeRow(raw({ pincode: "410206", original_completion: "2027-06-30", proposed_completion: "2026-12-31" }), 2);
    if ("error" in n) throw new Error("unexpected");
    expect(n.qaFlags).toEqual(expect.arrayContaining(["thane_district_with_panvel_pincode", "proposed_before_original_completion"]));
  });
  it("rejects invalid RERA ids and invalid dates", () => {
    expect(normalizeRow(raw({ rera_id: "P123" }), 2)).toMatchObject({ error: "invalid_rera_id" });
    const n = normalizeRow(raw({ registration_date: "2020-02-30" }), 2);
    if ("error" in n) throw new Error("unexpected");
    expect(n.registrationDate).toBeNull();
  });
  it("accepts the new 15-character RERA id format", () => {
    const n = normalizeRow(raw({ rera_id: "PR1240002501057" }), 2);
    expect("error" in n).toBe(false);
  });
});

describe("parseMahareraCsv", () => {
  it("parses real rows and keeps only MMR scope", () => {
    const r = parseMahareraCsv([HEADER, ...REAL_ROWS].join("\n"));
    expect(r.totalRows).toBe(2);
    expect(r.outOfScope).toBe(1);
    expect(r.inScope).toHaveLength(1);
    expect(r.inScope[0]).toMatchObject({
      reraId: "P51800028086", status: "ongoing_extended", totalUnits: 101, pincode: "400053",
      originalCompletion: "2026-06-30", proposedCompletion: "2027-02-28",
    });
    expect(r.asOf).toBe("2026-11-14");
  });
  it("rejects files with missing columns", () => {
    expect(() => parseMahareraCsv("rera_id,project_name\nP51800028086,X")).toThrow(/Missing expected column/);
  });
  it("is not vulnerable to prototype pollution via column headers", () => {
    const evil = `${HEADER},__proto__,constructor\n${REAL_ROWS[1]},polluted,polluted`;
    const r = parseMahareraCsv(evil);
    expect(r.inScope).toHaveLength(1);
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(typeof ({} as { constructor: unknown }).constructor).toBe("function");
  });
  it("detects duplicate RERA ids", () => {
    const r = parseMahareraCsv([HEADER, REAL_ROWS[1], REAL_ROWS[1]].join("\n"));
    expect(r.duplicateIds).toEqual(["P51800028086"]);
    expect(r.inScope).toHaveLength(1);
  });
});

describe("helpers", () => {
  it("normalizes promoter names for matching", () => {
    expect(normalizeKey("M/S. Shri Neelkanth Developers")).toBe("MSSHRINEELKANTHDEVELOPERS");
  });
  it("builds stable, unique slugs", () => {
    expect(slugify("Aditya Heights & Co. (Phase-2)")).toBe("aditya-heights-and-co-phase-2");
    expect(projectSlug("72 WEST", "P51800028086")).toBe("72-west-p51800028086");
    expect(projectSlug("–", "P51800028086")).toBe("project-p51800028086");
  });
  it("rolls up status by precedence", () => {
    expect(rollupStatus(["completed", "ongoing_extended"])).toBe("ongoing_extended");
    expect(rollupStatus([])).toBe("unknown");
  });
  it("diffs tracked fields", () => {
    const n = normalizeRow(raw(), 2);
    if ("error" in n) throw new Error("unexpected");
    const changes = diffRow({ ...n, status: "lapsed", totalUnits: 100 }, n);
    expect(changes).toEqual([{ reraId: n.reraId, field: "status", oldValue: "lapsed", newValue: "ongoing" }]);
  });
});
