import { describe, expect, it } from "vitest";
import { evidenceFromSignals, normalisePersonName, rankCandidates, scoreSignals, siteHost } from "./developer-mapping";

describe("scoreSignals", () => {
  it("combines distinct kinds (noisy-OR) and ignores repeats of one kind", () => {
    expect(scoreSignals([{ kind: "website", detail: "a.com" }])).toBe(0.9);
    expect(scoreSignals([{ kind: "name", detail: "x" }, { kind: "project", detail: "y" }])).toBe(0.7);
    expect(scoreSignals([{ kind: "name", detail: "x" }, { kind: "name", detail: "z" }])).toBe(0.4);
    expect(scoreSignals([])).toBe(0);
  });
});

describe("rankCandidates", () => {
  const hit = (id: number, kind: "website" | "name" | "person" | "project", projects = 1, detail: string = kind) => ({
    developerId: id, legalName: `Promoter ${id}`, projects, currentBrand: null, signal: { kind, detail },
  });

  it("merges signals per promoter, excludes members/dismissed, and ranks by score then projects", () => {
    const out = rankCandidates([hit(1, "name", 5), hit(2, "website", 1), hit(1, "project", 5), hit(3, "name", 9), hit(4, "website", 2)], new Set([4]));
    expect(out.map((c) => c.developerId)).toEqual([2, 1, 3]);
    expect(out[1].signals.map((s) => s.kind)).toEqual(["project", "name"]);
    expect(out[1].score).toBe(0.7);
  });

  it("does not duplicate an identical signal", () => {
    const out = rankCandidates([hit(1, "person", 1, "A B"), hit(1, "person", 1, "A B")], new Set());
    expect(out[0].signals).toHaveLength(1);
  });

  it("respects the limit", () => {
    expect(rankCandidates([hit(1, "name"), hit(2, "name"), hit(3, "name")], new Set(), 2)).toHaveLength(2);
  });
});

describe("helpers", () => {
  it("normalises person names for same-name matching", () => {
    expect(normalisePersonName("Mr. Rajesh  K. Shah")).toBe("RAJESH K SHAH");
    expect(normalisePersonName("SMT. KAVITA SHAH")).toBe("KAVITA SHAH");
  });
  it("extracts a site host", () => {
    expect(siteHost("https://www.Godrejproperties.com/mumbai")).toBe("godrejproperties.com");
    expect(siteHost("lodhagroup.in")).toBe("lodhagroup.in");
    expect(siteHost("")).toBeNull();
  });
  it("writes evidence text from signals", () => {
    expect(evidenceFromSignals([{ kind: "website", detail: "a.com" }, { kind: "name", detail: "“ACME”" }])).toBe("Same official website: a.com; Name starts with the developer's name: “ACME”");
  });
});
