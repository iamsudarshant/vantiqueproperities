import { describe, expect, it } from "vitest";
import { computeScore, coreFields, WEIGHTS, type ScoreInput } from "./score";

/** What the database holds today for a typical project: AskRera registry fields only. */
function registryOnly(): ScoreInput {
  return {
    registry: {
      registeredName: "SUSHANKU AVENUE 36", promoterName: "SUSHANKU REALTY PRIVATE LIMITED", projectType: "residential", status: "ongoing_extended",
      district: "Mumbai Suburban", taluka: "Andheri", pincode: "400104", registrationDate: "2022-06-20", originalCompletion: "2025-12-31",
      proposedCompletion: "2026-11-30", totalUnits: 277,
    },
    details: null,
    buildingCount: 0,
    unitTypes: [],
    promoter: { linked: true, promoterType: null, registryStatus: "pending", cinOrLlpin: null, incorporationDate: null, companyStatus: null, registeredAddress: null, directorCount: 0 },
    litigationScreened: [],
    media: { images: 0, primaryElevation: false, logo: false },
    market: { listings: 0 },
    location: { poiCount: 0, hasTransit: false },
  };
}

function full(): ScoreInput {
  return {
    ...registryOnly(),
    details: {
      planningAuthority: "MCGM", landAreaSqm: 1487.32, sanctionedBuiltupSqm: 12669.55, addressLine: "Goregaon West", village: "Pahadi Goregaon", ctsSurveyNo: "268A/1",
      boundaries: { east: "Road", west: "Plot", north: "Plot", south: "Road" }, latitude: 19.1602527, longitude: 72.8400458, extensionCount: 1,
      litigationDeclared: false, hasFinancialEncumbrance: true, lastReraUpdate: "2026-10-01",
    },
    buildingCount: 1,
    unitTypes: [{ carpetAreaSqm: 30, totalUnits: 180, bookedUnits: 120 }],
    promoter: { linked: true, promoterType: "company", registryStatus: "done", cinOrLlpin: "U70100MH2015PTC000000", incorporationDate: "2015-01-01", companyStatus: "Active", registeredAddress: "Mumbai", directorCount: 2 },
    litigationScreened: ["maharera_complaints", "ecourts", "bombay_hc", "nclt_ibbi", "consumer_commission"],
    media: { images: 3, primaryElevation: true, logo: true },
    market: { listings: 1 },
    location: { poiCount: 5, hasTransit: true },
  };
}

const comp = (i: ScoreInput, key: string) => computeScore(i).components.find((c) => c.key === key)!;

describe("completeness score", () => {
  it("weights add up to 100 in the spec's proportions", () => {
    expect(WEIGHTS).toEqual({ core: 40, unitTypes: 15, promoter: 15, litigation: 10, media: 10, marketLocation: 10 });
    expect(Object.values(WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it("a fully enriched project scores 100 and every component is full", () => {
    const r = computeScore(full());
    expect(r.score).toBe(100);
    for (const c of r.components) {
      expect(c.earned).toBe(c.weight);
      expect(c.missing).toEqual([]);
      expect(c.items.reduce((a, x) => a + x.points, 0)).toBeCloseTo(c.weight, 5);
    }
  });

  it("registry-only data scores low: 11 of 24 core fields + a linked promoter", () => {
    const r = computeScore(registryOnly());
    expect(coreFields(registryOnly()).filter((f) => f.ok)).toHaveLength(11);
    expect(comp(registryOnly(), "core").earned).toBeCloseTo((40 * 11) / 24, 1);
    expect(comp(registryOnly(), "promoter").earned).toBe(3);
    expect(r.score).toBe(21);
    expect(comp(registryOnly(), "core").missing).toContain("Planning authority");
    expect(comp(registryOnly(), "litigation").missing).toHaveLength(5);
  });

  it("litigation counts as screened with zero hits; partial screening earns partial credit", () => {
    const i = { ...registryOnly(), litigationScreened: ["maharera_complaints" as const] };
    expect(comp(i, "litigation").earned).toBe(4);
    expect(comp({ ...i, litigationScreened: ["maharera_complaints", "ecourts"] }, "litigation").earned).toBe(5.5);
  });

  it("unit types score by share of rows filled", () => {
    const i = { ...registryOnly(), unitTypes: [{ carpetAreaSqm: 30, totalUnits: 10, bookedUnits: null }, { carpetAreaSqm: null, totalUnits: 5, bookedUnits: null }] };
    expect(comp(i, "unitTypes").earned).toBe(6 + 1.5 + 3 + 0);
  });

  it("company registry is not applicable to individuals and firms", () => {
    const i = { ...registryOnly(), promoter: { ...registryOnly().promoter!, promoterType: "partnership" } };
    expect(comp(i, "promoter").earned).toBe(15);
    const j = { ...registryOnly(), promoter: { ...registryOnly().promoter!, registryStatus: "not_applicable" } };
    expect(comp(j, "promoter").earned).toBe(13);
    expect(comp({ ...registryOnly(), promoter: null }, "promoter").earned).toBe(0);
  });

  it("boundaries count only when all four sides are present; booleans count when false", () => {
    const f = full();
    const i = { ...f, details: { ...f.details!, boundaries: { ...f.details!.boundaries, south: null } } };
    expect(comp(i, "core").missing).toEqual(["Boundaries (all four sides)"]);
    expect(coreFields(f).find((x) => x.key === "litigation_declared")!.ok).toBe(true);
  });
});
