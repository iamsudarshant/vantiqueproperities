import { describe, expect, it } from "vitest";
import { computeRiskFlags, riskFlagsFromColumn, riskFlagsToColumn } from "./risk";

describe("computeRiskFlags", () => {
  it("raises nothing when data is unknown", () => {
    expect(computeRiskFlags({})).toEqual([]);
  });
  it("active companies are clean", () => {
    expect(computeRiskFlags({ companyStatus: "Active" })).toEqual([]);
    expect(computeRiskFlags({ companyStatus: "ACTIVE" })).toEqual([]);
  });
  it("status markers", () => {
    expect(computeRiskFlags({ companyStatus: "Strike Off" })).toEqual(["status_not_active", "strike_off"]);
    expect(computeRiskFlags({ companyStatus: "Under Process of Striking Off" })).toEqual(["status_not_active", "strike_off"]);
    expect(computeRiskFlags({ companyStatus: "Under Liquidation" })).toEqual(["status_not_active", "under_liquidation"]);
    expect(computeRiskFlags({ companyStatus: "Dissolved" })).toEqual(["status_not_active", "under_liquidation"]);
    expect(computeRiskFlags({ companyStatus: "Dormant" })).toEqual(["status_not_active"]);
    expect(computeRiskFlags({ companyStatus: "Amalgamated" })).toEqual(["status_not_active"]);
  });
  it("open charges above the threshold", () => {
    const open = (n: number) => Array.from({ length: n }, () => ({ status: "open" as const }));
    expect(computeRiskFlags({ charges: open(5) })).toEqual([]);
    expect(computeRiskFlags({ charges: [...open(6), { status: "satisfied" }] })).toEqual(["many_open_charges"]);
    expect(computeRiskFlags({ charges: open(3) }, { maxOpenCharges: 2 })).toEqual(["many_open_charges"]);
  });
  it("recently incorporated SPV", () => {
    expect(computeRiskFlags({ incorporationDate: "2024-03-01", firstRegistrationDate: "2024-12-15" })).toEqual(["recent_spv"]);
    expect(computeRiskFlags({ incorporationDate: "2023-01-01", firstRegistrationDate: "2024-01-01" })).toEqual([]);
    expect(computeRiskFlags({ incorporationDate: "2023-01-02", firstRegistrationDate: "2024-01-01" })).toEqual(["recent_spv"]);
    expect(computeRiskFlags({ incorporationDate: "2025-01-01", firstRegistrationDate: "2024-01-01" })).toEqual(["incorporated_after_first_registration"]);
    expect(computeRiskFlags({ incorporationDate: "2025-01-01" })).toEqual([]);
  });
  it("round-trips the column format", () => {
    const f = computeRiskFlags({ companyStatus: "Strike Off", incorporationDate: "2024-03-01", firstRegistrationDate: "2024-06-01" });
    expect(riskFlagsFromColumn(riskFlagsToColumn(f))).toEqual(f);
    expect(riskFlagsToColumn([])).toBeNull();
    expect(riskFlagsFromColumn("strike_off,bogus")).toEqual(["strike_off"]);
  });
});
