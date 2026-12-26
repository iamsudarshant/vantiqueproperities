import { describe, expect, it } from "vitest";
import { baseProjectName, developerDirectorySchema, directoryHref, directorySortName, likeTerm, pickKnownFor, projectIndexSchema, areaRankOfKey } from "./directory-core";

describe("baseProjectName", () => {
  it.each([
    ["Godrej Avenue Eleven - Tower A", "GODREJ AVENUE ELEVEN"],
    ["GODREJ AVENUE ELEVEN PHASE 2", "GODREJ AVENUE ELEVEN"],
    ["Lodha Crown Kolshet-Tower 1", "LODHA CROWN KOLSHET"],
    ["Runwal One-Tower D1", "RUNWAL ONE"],
    ["Wise City, South Block Phase I, Plot RZ8 Building 5 Wing D2", "WISE CITY"],
    ["MARATHON FUTUREX 2", "MARATHON FUTUREX"],
    ["Piramal Aranya - Wing A", "PIRAMAL ARANYA"],
    ["Bhoomi Castle, Phase I", "BHOOMI CASTLE"],
    ["Sai Darshan", "SAI DARSHAN"],
  ])("%s → %s", (name, base) => expect(baseProjectName(name)).toBe(base));

  it("never strips a name down to nothing", () => {
    expect(baseProjectName("A")).toBe("A");
    expect(baseProjectName("Tower 1")).toBe("TOWER");
    expect(baseProjectName("Phase 2")).toBe("PHASE");
  });
});

describe("pickKnownFor", () => {
  const row = (id: number, name: string, units: number | null, lastReg: string | null) => ({ id, slug: `p-${id}`, name, units, lastReg });

  it("ranks by units, adds phases of one development together, and links to its largest phase", () => {
    const out = pickKnownFor([
      row(1, "Alpha Heights - Tower A", 300, "2021-01-01"),
      row(2, "Alpha Heights - Tower B", 400, "2023-01-01"),
      row(3, "Beta Residency", 650, "2020-01-01"),
      row(4, "Gamma Plaza", 100, "2024-05-01"),
      row(5, "Delta Court", 50, "2019-01-01"),
    ]);
    expect(out.map((k) => k.name)).toEqual(["Alpha Heights - Tower B", "Beta Residency", "Gamma Plaza"]);
    expect(out[0]).toMatchObject({ units: 700, phases: 2, slug: "p-2" });
  });

  it("breaks ties (and unknown units) by the most recent registration", () => {
    const out = pickKnownFor([row(1, "Old One", null, "2015-01-01"), row(2, "New One", null, "2024-01-01"), row(3, "Mid One", null, null)], 2);
    expect(out.map((k) => k.name)).toEqual(["New One", "Old One"]);
  });

  it("merges a longer multi-word base into an existing shorter one", () => {
    const out = pickKnownFor([row(1, "Wise City, South Block", 450, null), row(2, "Wise City RZ8 Wing A2", 663, null), row(3, "Other", 10, null)]);
    expect(out[0]).toMatchObject({ units: 1113, phases: 2, slug: "p-2" });
  });

  it("returns nothing for no projects", () => expect(pickKnownFor([])).toEqual([]));
});

describe("params", () => {
  it("parses developer directory params defensively", () => {
    expect(developerDirectorySchema.parse({ q: "  Bhoomi   Park ", letter: "g", area: "malad", page: "2" })).toEqual({ q: "Bhoomi Park", letter: "G", area: "malad", page: 2 });
    expect(developerDirectorySchema.parse({ letter: "ab", area: "paris", page: "1e20" })).toEqual({ q: "", letter: null, area: null, page: 10_000 });
    expect(developerDirectorySchema.parse({ letter: "#", page: "-3" })).toMatchObject({ letter: "#", page: 1 });
    expect(developerDirectorySchema.parse({ q: ["a", "b"] }).q).toBe("a");
  });

  it("parses project index params defensively", () => {
    expect(projectIndexSchema.parse({ status: "active", district: "mumbai-suburban", area: "borivali" })).toMatchObject({ status: "active", district: "mumbai-suburban", area: "borivali" });
    expect(projectIndexSchema.parse({ status: "bogus", district: "DROP TABLE" })).toMatchObject({ status: null, district: null });
  });

  it("maps area keys to their stored rank", () => {
    expect(areaRankOfKey("malad")).toBe(1);
    expect(areaRankOfKey("borivali")).toBe(6);
    expect(areaRankOfKey(null)).toBeNull();
  });
});

describe("helpers", () => {
  it("escapes LIKE wildcards", () => expect(likeTerm("50%_off\\")).toBe("%50\\%\\_off\\\\%"));
  it("drops empty params and page 1 from links", () => {
    expect(directoryHref("/developers", { q: "", letter: "A", page: 1 })).toBe("/developers?letter=A");
    expect(directoryHref("/projects", { q: "s v road", page: 3 })).toBe("/projects?q=s+v+road&page=3");
    expect(directoryHref("/projects", {})).toBe("/projects");
  });
  it("sorts names without legal prefixes", () => {
    expect(directorySortName("M/S Gauri Land Developers LLP")).toBe("GAURI LAND DEVELOPERS LLP");
    expect(directorySortName("The Wadhwa Group")).toBe("WADHWA GROUP");
    expect(directorySortName("Messrs. Alpha")).toBe("ALPHA");
  });
});
