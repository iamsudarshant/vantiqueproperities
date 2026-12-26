import { describe, expect, it } from "vitest";
import { bestPublicPrice, type PriceCandidate } from "./best";
import { matchByName, matchByRera, scoreCandidate, type ProjectCandidate } from "./match";
import { checkManualSource, MARKET_SOURCES, marketSource, priceLabel, sourceForUrl } from "./sources";

const c = (p: Partial<PriceCandidate>): PriceCandidate => ({
  basis: "manual_cited", group: "g1", priceMin: 10_000_000, priceMax: null, sourceName: "Housiey", sourceUrl: "https://housiey.com/projects/a", asOf: "2026-11-10", ...p,
});

describe("bestPublicPrice", () => {
  it("returns null without a priced candidate", () => {
    expect(bestPublicPrice([])).toBeNull();
    expect(bestPublicPrice([c({ priceMin: null })])).toBeNull();
  });

  it("combines the rows of one source reading into a range and labels it with source + date", () => {
    const r = bestPublicPrice([c({ priceMin: 8_500_000 }), c({ priceMin: 11_300_000, priceMax: 15_200_000 })])!;
    expect(r).toMatchObject({ priceMin: 8_500_000, priceMax: 15_200_000, basis: "manual_cited", asOf: "2026-11-10" });
    expect(r.label).toBe("Housiey, checked 10 Nov 2026");
  });

  it("a stronger basis wins even when a weaker one is newer (no lower-confidence overwrite)", () => {
    const r = bestPublicPrice([
      c({ basis: "developer_claim", group: "dev", priceMin: 20_000_000, sourceName: "Developer site", asOf: "2026-01-05" }),
      c({ basis: "manual_cited", group: "m", priceMin: 18_000_000, asOf: "2026-11-15" }),
    ])!;
    expect(r.basis).toBe("developer_claim");
    expect(r.priceMin).toBe(20_000_000);
    expect(r.label).toBe("Developer-published price, 5 Jan 2026");
  });

  it("verified beats developer_claim", () => {
    const r = bestPublicPrice([c({ basis: "developer_claim", group: "d" }), c({ basis: "verified", group: "v", priceMin: 9_000_000, asOf: "2025-06-01" })])!;
    expect(r.basis).toBe("verified");
    expect(r.label).toBe("Verified price, 1 Jun 2025");
  });

  it("Housiey automated reads (portal_listed) rank below cited manual entries but are public when nothing stronger exists", () => {
    const auto = c({ basis: "portal_listed", group: "auto", priceMin: 12_200_000, priceMax: 15_200_000, asOf: "2026-11-17" });
    expect(bestPublicPrice([auto])).toMatchObject({ basis: "portal_listed", label: "Housiey, checked 17 Nov 2026", sourceUrl: "https://housiey.com/projects/a" });
    expect(bestPublicPrice([auto, c({ group: "m", priceMin: 9_000_000, asOf: "2026-01-01" })])!.basis).toBe("manual_cited");
    expect(bestPublicPrice([auto, c({ basis: "developer_claim", group: "d", asOf: "2025-01-01" })])!.basis).toBe("developer_claim");
  });

  it("within one basis the newest reading wins (older readings are history, not merged)", () => {
    const r = bestPublicPrice([c({ group: "old", priceMin: 7_000_000, asOf: "2026-01-01" }), c({ group: "new", priceMin: 9_000_000, asOf: "2026-11-01" })])!;
    expect(r.priceMin).toBe(9_000_000);
    expect(r.priceMax).toBeNull();
  });
});

describe("matching", () => {
  const known = new Map([["P51700051409", { projectId: 7 }], ["P51700051410", { projectId: 7 }], ["P51800000001", { projectId: 9 }]]);

  it("matches by RERA when all known IDs belong to one project", () => {
    expect(matchByRera(["P51700051409", "P51700051410"], known)).toMatchObject({ ok: true, projectId: 7, method: "rera_on_page" });
  });
  it("skips pages whose RERA IDs span several projects or are unknown; no RERA → null (name fallback)", () => {
    expect(matchByRera(["P51700051409", "P51800000001"], known)).toMatchObject({ ok: false });
    expect(matchByRera(["PM1181012601612"], known)).toMatchObject({ ok: false });
    expect(matchByRera([], known)).toBeNull();
  });

  const cand = (p: Partial<ProjectCandidate>): ProjectCandidate => ({
    projectId: 1, reraId: "P51800000001", name: "Kanakia Beverly Heights", developer: "KANAKIA SPACES REALTY PRIVATE LIMITED", place: "Bhayandar East, Thane", pincode: "401105", ...p,
  });
  const page = { reraIds: [], name: "Kanakia Beverly Heights", developer: "Kanakia Group", locality: "Bhayandar East", pincode: null };

  it("needs name + locality + developer for a name match", () => {
    expect(scoreCandidate(page, cand({}))).toBe(1);
    expect(scoreCandidate(page, cand({ place: "Powai" }))).toBe(0.8);
    expect(scoreCandidate(page, cand({ developer: "Lodha Developers" }))).toBe(0.8);
    expect(scoreCandidate(page, cand({ name: "Kanakia Beverly Hills" }))).toBe(0);
    expect(matchByName(page, [cand({})])).toMatchObject({ ok: true, method: "name_locality_developer", projectId: 1 });
    expect(matchByName(page, [cand({ place: "Powai" })])).toMatchObject({ ok: false });
  });
  it("refuses ambiguous name matches and very short names", () => {
    expect(matchByName(page, [cand({ projectId: 1 }), cand({ projectId: 2 })])).toMatchObject({ ok: false });
    expect(matchByName({ ...page, name: "Opal" }, [cand({ name: "Opal" })])).toMatchObject({ ok: false });
  });
});

describe("source policy", () => {
  it("maps URLs to portals by host", () => {
    expect(sourceForUrl("https://www.squareyards.com/x")?.code).toBe("squareyards");
    expect(sourceForUrl("https://property.magicbricks.com/terms")?.code).toBe("magicbricks");
    expect(sourceForUrl("https://www.lodhagroup.in/projects/x")).toBeNull();
  });
  it("refuses Square Yards even for manual capture", () => {
    expect(checkManualSource("squareyards", "https://www.squareyards.com/mumbai/project/x")).toMatch(/forbid/);
  });
  it("requires the URL to belong to the chosen source, and refuses portals cited as developer/other", () => {
    expect(checkManualSource("housiey", "https://www.nobroker.in/x")).toMatch(/NoBroker/);
    expect(checkManualSource("developer_official", "https://www.99acres.com/x")).toMatch(/99acres/);
    expect(checkManualSource("other", "https://www.google.com/search?q=x")).toMatch(/portal|search/);
    expect(checkManualSource("developer_official", "ftp://x.example/a")).toMatch(/http/);
    expect(checkManualSource("nope", "https://x.example")).toMatch(/Choose/);
  });
  it("accepts allowed combinations and knows which may be public", () => {
    const h = checkManualSource("housiey", "https://housiey.com/projects/kanakia-beverly-heights");
    expect(typeof h === "string" ? h : h.publicDisplay).toBe(true);
    const n = checkManualSource("nobroker", "https://www.nobroker.in/project/x");
    expect(typeof n === "string" ? n : n.publicDisplay).toBe(false);
    const d = checkManualSource("developer_official", "https://www.godrejproperties.com/mumbai/residential/x");
    expect(typeof d === "string" ? d : d.manualConfidence).toBe("developer_claim");
    expect(marketSource("mpe")?.automated).toBe(true);
    expect(marketSource("magicbricks")?.automated).toBe(false);
    // Owner decision 2026-11-17: Housiey automated reads may be public; MPE's stay internal.
    expect(marketSource("housiey")?.automatedPublic).toBe(true);
    expect(marketSource("mpe")?.automatedPublic).toBe(true); // owner permission 2026-12-17
    expect(MARKET_SOURCES.filter((s) => s.automatedPublic).map((s) => s.code)).toEqual(["housiey", "mpe"]);
  });
  it("labels prices", () => {
    expect(priceLabel("developer_claim", "x", "2026-11-12")).toBe("Developer-published price, 12 Nov 2026");
    expect(priceLabel("manual_cited", "Mumbai Property Exchange", "2026-11-13")).toBe("Mumbai Property Exchange, checked 13 Nov 2026");
  });
});
