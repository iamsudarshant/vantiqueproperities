import { describe, expect, it } from "vitest";
import { parseFilters } from "./filters";
import { buildWhere, developerInitials, lockedOrder } from "./projects";

describe("developerInitials (map pin badge)", () => {
  it("skips legal forms and generic trade words", () => {
    expect(developerInitials("SHETH DEVELOPERS PRIVATE LIMITED", "72 WEST")).toBe("S");
    expect(developerInitials("M/S. ASHAPURA DEVELOPERS", "ADITYA HEIGHTS")).toBe("A");
    expect(developerInitials("Godrej Properties Ltd", "Godrej Hillside")).toBe("G");
  });
  it("takes the first letter of up to two remaining words", () => {
    expect(developerInitials("CITY AND INDUSTRIAL DEVELOPMENT CORPORATION OF MAHARASHTRA LIMITED", "Plot 1")).toBe("CI");
    expect(developerInitials("Raj Kumar Realty Group", "x")).toBe("RK");
    expect(developerInitials("Lodha Realty Group", "x")).toBe("L");
  });
  it("falls back to the project name only when there is no developer", () => {
    expect(developerInitials(null, "72 West")).toBe("72");
    // A developer with only generic words keeps its own initials (never the project name), so all its pins match.
    expect(developerInitials("M/S BUILDERS AND DEVELOPERS LLP", "Aditya Heights")).toBe("BD");
  });
});

describe("buildWhere / lockedOrder: public-access guards (review 2026-11-24)", () => {
  it("excludes override-locked projects from the predicate that uses their locked value", () => {
    const f = { ...parseFilters({ minUnits: "500", from: "2027", type: "residential", view: "72.8,19.0,73.0,19.2" }), lockedIds: { units: [7], completion: [8, 9], type: [7], pin: [8] } };
    const w = buildWhere(f);
    expect(w.sql).toContain("(p.total_units >= ? AND p.id NOT IN (7))");
    expect(w.sql).toContain("(p.latest_completion >= ? AND p.id NOT IN (8,9))");
    expect(w.sql).toContain("(p.project_type IN (?) AND p.id NOT IN (7))");
    expect(w.sql).toMatch(/p\.lng BETWEEN \? AND \? AND p\.id NOT IN \(8\)/);
    expect(buildWhere(parseFilters({ minUnits: "500" })).sql).not.toContain("NOT IN");
  });
  it("public search never touches search_text (it holds the PIN code); an override-locked address matches on name only", () => {
    const pub = buildWhere({ ...parseFilters({ q: "400064" }), publicSearch: true });
    expect(pub.sql).not.toContain("search_text");
    expect(pub.sql).toContain("d.legal_name LIKE ?");
    expect(pub.params).toHaveLength(4);
    const own = buildWhere({ ...parseFilters({ q: "malad" }), lockedIds: { address: [5] } });
    expect(own.sql).toContain("(p.name LIKE ? OR (p.search_text LIKE ? AND p.id NOT IN (5)))");
  });
  it("only integer ids are inlined", () => {
    const w = buildWhere({ ...parseFilters({ minUnits: "1" }), lockedIds: { units: [3, 1.5, -2, Number.NaN] as number[] } });
    expect(w.sql).toContain("NOT IN (3)");
  });
  it("sorts override-locked values as unknown", () => {
    const o = lockedOrder("p.total_units IS NULL, p.total_units DESC, p.id", { lockedIds: { units: [7, 8] } });
    expect(o).toBe("(CASE WHEN p.id IN (7,8) THEN NULL ELSE p.total_units END) IS NULL, (CASE WHEN p.id IN (7,8) THEN NULL ELSE p.total_units END) DESC, p.id");
    expect(lockedOrder("p.latest_completion ASC", {})).toBe("p.latest_completion ASC");
  });
});
