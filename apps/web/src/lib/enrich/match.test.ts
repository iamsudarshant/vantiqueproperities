import { describe, expect, it } from "vitest";
import type { ExtractedFact } from "./extract";
import { factsForMatch, matchPage, normName } from "./match";

const ctx = (o: Partial<Parameters<typeof matchPage>[1]> = {}) => ({
  reraToProject: new Map<string, number>(),
  developerProjectsByName: new Map<string, number[]>(),
  siteLabel: "Oberoi Realty",
  ...o,
});

describe("normName", () => {
  it("keeps upper-case alphanumerics only", () => {
    expect(normName("Run-way Heights, Phase 2")).toBe("RUNWAYHEIGHTSPHASE2");
  });
});

describe("matchPage: RERA ID", () => {
  it("matches when the page's known RERA IDs all belong to one project", () => {
    const m = matchPage({ reraIds: ["P51800005229", "P51800099999"], names: [] }, ctx({ reraToProject: new Map([["P51800005229", 7089]]) }));
    expect(m).toEqual({ ok: true, projectId: 7089, method: "rera_id", reraIds: ["P51800005229"] });
  });

  it("matches two phases registered under the same project", () => {
    const m = matchPage({ reraIds: ["P1", "P2"], names: [] }, ctx({ reraToProject: new Map([["P1", 5], ["P2", 5]]) }));
    expect(m).toMatchObject({ ok: true, projectId: 5 });
  });

  it("discards listing pages with several projects", () => {
    const m = matchPage({ reraIds: ["P1", "P2"], names: [] }, ctx({ reraToProject: new Map([["P1", 5], ["P2", 6]]) }));
    expect(m.ok).toBe(false);
  });

  it("discards pages whose RERA IDs are unknown, even if the name matches", () => {
    const m = matchPage(
      { reraIds: ["P52100000001"], names: ["Esquire"] },
      ctx({ developerProjectsByName: new Map([["ESQUIRE", [7089]]]) }),
    );
    expect(m).toMatchObject({ ok: false });
  });
});

describe("matchPage: name + developer", () => {
  const byName = new Map([["ESQUIRE", [7089]], ["ELYSIANTOWERA", [8897]], ["SKY", [1]], ["TWINS", [2, 3]]]);

  it("matches an exact normalised name among the developer's projects", () => {
    expect(matchPage({ reraIds: [], names: ["esquire"] }, ctx({ developerProjectsByName: byName }))).toEqual({
      ok: true, projectId: 7089, method: "name_developer", name: "esquire",
    });
    expect(matchPage({ reraIds: [], names: ["Elysian – Tower A"] }, ctx({ developerProjectsByName: byName }))).toMatchObject({ ok: true, projectId: 8897 });
  });

  it("strips the site's brand prefix as a second variant", () => {
    expect(matchPage({ reraIds: [], names: ["Oberoi Esquire"] }, ctx({ developerProjectsByName: byName }))).toMatchObject({ ok: true, projectId: 7089 });
  });

  it("never matches partial names", () => {
    expect(matchPage({ reraIds: [], names: ["Esquire Phase 2"] }, ctx({ developerProjectsByName: byName })).ok).toBe(false);
  });

  it("refuses names that are too short to be specific", () => {
    expect(matchPage({ reraIds: [], names: ["Sky"] }, ctx({ developerProjectsByName: byName })).ok).toBe(false);
  });

  it("refuses ambiguous names (two projects of the developer) and pages naming two projects", () => {
    expect(matchPage({ reraIds: [], names: ["Twins"] }, ctx({ developerProjectsByName: new Map([["TWINS", [2, 3]]]) })).ok).toBe(false);
    expect(matchPage({ reraIds: [], names: ["Esquire", "Elysian Tower A"] }, ctx({ developerProjectsByName: byName })).ok).toBe(false);
  });

  it("does not match without linked developers", () => {
    expect(matchPage({ reraIds: [], names: ["Esquire"] }, ctx()).ok).toBe(false);
  });
});

describe("factsForMatch", () => {
  const facts: ExtractedFact[] = [{ kind: "price", value: { priceMinInr: 12_000_000, priceMaxInr: null }, evidence: "₹ 1.2 Cr", via: "text" }];
  it("adds a rera_link fact with its evidence for RERA matches", () => {
    const out = factsForMatch({ ok: true, projectId: 1, method: "rera_id", reraIds: ["P51800005229"] }, facts, "https://x/p", { P51800005229: "RERA No. P51800005229" });
    expect(out).toEqual([
      { kind: "price", value: { priceMinInr: 12_000_000, priceMaxInr: null }, evidence: "₹ 1.2 Cr" },
      { kind: "rera_link", value: { reraId: "P51800005229", url: "https://x/p" }, evidence: "RERA No. P51800005229" },
    ]);
  });
  it("adds no rera_link for name matches", () => {
    expect(factsForMatch({ ok: true, projectId: 1, method: "name_developer", name: "X" }, facts, "https://x/p")).toHaveLength(1);
  });
});
