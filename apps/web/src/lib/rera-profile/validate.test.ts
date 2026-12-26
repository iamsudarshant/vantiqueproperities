import { describe, expect, it } from "vitest";
import {
  crossCheck, isInMaharashtra, isResidentialType, normalizeReraId, sqmToSqft, toIstIso, utcSqlToIst, validateAgents, validateBuildings,
  validateDetails, validateParking, validateUnitTypes,
} from "./validate";

describe("rera-profile validation", () => {
  it("normalises RERA IDs", () => {
    expect(normalizeReraId(" p51800046272 ")).toBe("P51800046272");
    expect(normalizeReraId("P5180004627")).toBeNull();
    expect(normalizeReraId("PR1234567890")).toBeNull();
  });

  it("converts sq m to sq ft (×10.7639, 2 dp, same as the DB generated column)", () => {
    expect(sqmToSqft(55.5)).toBe(597.4);
    expect(sqmToSqft(null)).toBeNull();
  });

  it("checks coordinates are inside Maharashtra", () => {
    expect(isInMaharashtra(19.1602527, 72.8400458)).toBe(true);
    expect(isInMaharashtra(72.84, 19.16)).toBe(false); // swapped
    expect(isInMaharashtra(28.61, 77.2)).toBe(false); // Delhi
    expect(validateDetails({ latitude: 19.16 }).errors[0]).toMatch(/both latitude and longitude/);
    expect(validateDetails({ latitude: 28.61, longitude: 77.2 }).errors[0]).toMatch(/outside Maharashtra/);
  });

  it("requires revised completion ≥ original", () => {
    expect(validateDetails({ original_completion: "2025-12-31", revised_completion: "2026-11-30" }).errors).toEqual([]);
    expect(validateDetails({ original_completion: "2025-12-31", revised_completion: "2025-06-30" }).errors[0]).toMatch(/before the original/);
    expect(validateDetails({ original_completion: "2025-02-30" }).errors[0]).toMatch(/valid date/);
  });

  it("validates IFSC and areas", () => {
    expect(validateDetails({ bank_ifsc: "HDFC0001234" }).errors).toEqual([]);
    expect(validateDetails({ bank_ifsc: "HDFC1234" }).errors).toHaveLength(1);
    expect(validateDetails({ land_area_sqm: -1 }).errors).toHaveLength(1);
  });

  it("blocks booked > total and warns on unusual residential carpet area", () => {
    const r = validateUnitTypes([
      { apartment_type: "2 BHK", carpet_area_sqm: 55, total_units: 10, booked_units: 11 },
      { apartment_type: "1 BHK", carpet_area_sqm: 600, total_units: 5 },
      { apartment_type: "Shop", carpet_area_sqm: 900, total_units: 2 },
    ], "residential");
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/booked units \(11\) exceed total units \(10\)/);
    expect(r.warnings).toHaveLength(1);
    expect(r.warnings[0]).toMatch(/1 BHK/);
  });

  it("classifies residential unit labels", () => {
    expect(isResidentialType("2 BHK", "commercial")).toBe(true);
    expect(isResidentialType("Office", "residential")).toBe(false);
    expect(isResidentialType("Type A", "residential")).toBe(true);
    expect(isResidentialType("Type A", "commercial")).toBe(false);
  });

  it("checks building arithmetic and duplicates", () => {
    const ok = validateBuildings([{ building_name: "Building 1", sanctioned_floors: 23, habitable_floors: 22, residential_units: 273, non_residential_units: 4, total_units: 277 }]);
    expect(ok).toEqual({ errors: [], warnings: [] });
    const bad = validateBuildings([
      { building_name: "A", residential_units: 10, non_residential_units: 1, total_units: 12 },
      { building_name: "a" },
    ]);
    expect(bad.warnings).toHaveLength(1);
    expect(bad.errors[0]).toMatch(/duplicate/);
  });

  it("checks parking and agents", () => {
    expect(validateParking([{ parking_type: "Closed / covered", four_wheeler: 51, total: 204 }])).toEqual({ errors: [], warnings: [] });
    expect(validateParking([{ parking_type: "Open", total: 5, allotted: 6 }]).errors).toHaveLength(1);
    expect(validateAgents([{ agent_name: "X", agent_rera_no: "A51800012345" }]).warnings).toEqual([]);
    expect(validateAgents([{ agent_name: "X", agent_rera_no: "123" }]).warnings).toHaveLength(1);
  });

  it("cross-checks totals", () => {
    expect(crossCheck([{ building_name: "B", total_units: 277 }], [], 277)).toEqual([]);
    expect(crossCheck([{ building_name: "B", total_units: 270 }], [{ apartment_type: "2 BHK", total_units: 260 }], 277)).toHaveLength(2);
  });

  it("formats IST timestamps", () => {
    expect(toIstIso(new Date("2026-11-17T10:00:00Z"))).toBe("2026-11-17T15:30:00+05:30");
    expect(utcSqlToIst("2026-11-17 20:00:00")).toBe("2026-11-18T01:30:00+05:30");
  });
});
