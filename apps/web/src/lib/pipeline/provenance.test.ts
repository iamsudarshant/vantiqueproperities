import { describe, expect, it } from "vitest";
import { confidenceClass, decideWrite, isMahaReraSource, isRegulatedField, normalizeValue, type CurrentValue } from "./provenance";

const MAHA = { code: "maharera_portal", kind: "registry" };
const ASKRERA = { code: "askrera_maharera_projects", kind: "registry_derived" };
const SITE = { code: "developer_site", kind: "developer_site" };
const cur = (value: unknown, source = MAHA, score: number | null = 1, cls: CurrentValue["confidenceClass"] = "verified"): CurrentValue => ({
  value, source, confidenceScore: score, confidenceClass: cls, provenanceId: 7,
});

describe("regulated fields and sources", () => {
  it("knows the regulated fields", () => {
    for (const f of ["land_area_sqm", "total_units", "residential_units", "carpet_area_sqm", "registration_date", "proposed_completion_revised", "promoter_name_raw", "status"]) {
      expect(isRegulatedField(f), f).toBe(true);
    }
    expect(isRegulatedField("rows", "rera_unit_types")).toBe(true);
    expect(isRegulatedField("rows", "rera_professionals")).toBe(false);
    expect(isRegulatedField("address_line")).toBe(false);
    expect(isRegulatedField("latitude")).toBe(false);
  });

  it("treats MahaRERA and the registry snapshot as MahaRERA", () => {
    expect(isMahaReraSource(MAHA)).toBe(true);
    expect(isMahaReraSource(ASKRERA)).toBe(true);
    expect(isMahaReraSource(SITE)).toBe(false);
  });

  it("maps scores to confidence classes", () => {
    expect(confidenceClass(1)).toBe("verified");
    expect(confidenceClass(0.7)).toBe("indicative");
    expect(confidenceClass(0.4)).toBe("estimated");
    expect(confidenceClass(0)).toBe("unavailable");
  });

  it("normalises values for comparison", () => {
    expect(normalizeValue("1487.320")).toBe(1487.32);
    expect(normalizeValue(true)).toBe(1);
    expect(normalizeValue(" x ")).toBe("x");
    expect(normalizeValue("")).toBeNull();
    expect(normalizeValue("2025-12-31T00:00:00Z")).toBe("2025-12-31");
  });
});

describe("decideWrite", () => {
  const inc = (value: unknown, source = SITE, confidence = 0.6) => ({ value, source, confidence });

  it("inserts when there is no current value", () => {
    expect(decideWrite("land_area_sqm", "rera_project_details", null, inc(1487.32)).action).toBe("insert");
  });

  it("does nothing for the same value or a null incoming value", () => {
    expect(decideWrite("land_area_sqm", "rera_project_details", cur("1487.32"), inc(1487.32)).action).toBe("unchanged");
    expect(decideWrite("land_area_sqm", "rera_project_details", cur(1487.32), inc(null)).action).toBe("skip_null");
  });

  it("MahaRERA wins on regulated fields against non-MahaRERA sources", () => {
    expect(decideWrite("total_units", "rera_registration", cur(277, ASKRERA, 0.95), inc(280, SITE, 0.99)).action).toBe("maharera_wins");
    expect(decideWrite("rows", "rera_unit_types", cur([{ a: 1 }]), inc([{ a: 2 }], SITE, 1)).action).toBe("maharera_wins");
  });

  it("never overwrites a verified value with a lower-confidence one", () => {
    // Non-regulated field, verified current, lower incoming → manual review.
    expect(decideWrite("address_line", "rera_project_details", cur("A", SITE, 0.95), inc("B", SITE, 0.6)).action).toBe("keep_verified");
    // MahaRERA vs registry snapshot on a regulated field: both MahaRERA, lower confidence → review, not overwrite.
    expect(decideWrite("total_units", "rera_registration", cur(277, ASKRERA, 0.95), inc(280, MAHA, 0.9)).action).toBe("keep_verified");
  });

  it("overwrites when the incoming value is at least as confident", () => {
    expect(decideWrite("total_units", "rera_registration", cur(277, ASKRERA, 0.95), inc(280, MAHA, 1)).action).toBe("overwrite");
    expect(decideWrite("address_line", "rera_project_details", cur("A", SITE, 0.6, "indicative"), inc("B", SITE, 0.6)).action).toBe("overwrite");
  });
});
