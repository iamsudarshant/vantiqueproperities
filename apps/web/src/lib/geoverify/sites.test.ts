import { describe, expect, it } from "vitest";
import type { ExtractedCoord } from "./coords";
import { isAllowedSeed, siteObservations, urlPriority, type SitePage } from "./sites";

const c = (lat: number, lng: number, kind: ExtractedCoord["kind"] = "map_embed", coarse = false): ExtractedCoord => ({ lat, lng, kind, excerpt: "", coarse });
const page = (url: string, projectIds: number[], coords: ExtractedCoord[]): SitePage => ({ url, projectIds, coords, retrievedAt: "2026-11-17T00:00:00Z" });

describe("site observations", () => {
  const rera = new Map([[1, ["P51700000001"]], [2, ["P51700000002"]]]);
  it("keeps a project page's own map point", () => {
    const r = siteObservations([page("https://x/p1", [1], [c(19.23, 72.99)])], rera);
    expect(r).toMatchObject([{ projectId: 1, lat: 19.23, lng: 72.99, score: 0.6, reraIds: ["P51700000001"] }]);
  });
  it("drops site-wide (office) coordinates shared by pages of different projects", () => {
    const office = c(19.0, 72.83);
    const r = siteObservations([page("https://x/p1", [1], [office, c(19.23, 72.99)]), page("https://x/p2", [2], [office])], rera);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ projectId: 1, lat: 19.23 });
  });
  it("ignores pages with several projects, no project, coarse points or far-apart points", () => {
    expect(siteObservations([page("https://x/list", [1, 2], [c(19.23, 72.99)])], rera)).toEqual([]);
    expect(siteObservations([page("https://x/home", [], [c(19.23, 72.99)])], rera)).toEqual([]);
    expect(siteObservations([page("https://x/p1", [1], [c(19.2, 72.9, "map_link", true)])], rera)).toEqual([]);
    expect(siteObservations([page("https://x/p1", [1], [c(19.23, 72.99), c(19.3, 72.99)])], rera)).toEqual([]);
  });
  it("prefers schema.org geo over a map link on the same page", () => {
    const r = siteObservations([page("https://x/p1", [1], [c(19.2301, 72.9901, "map_link"), c(19.2302, 72.9902, "schema_geo")])], rera);
    expect(r[0].kind).toBe("schema_geo");
  });
});

describe("crawl helpers", () => {
  it("never seeds listing portals", () => {
    expect(isAllowedSeed("https://www.99acres.com/")).toBe(false);
    expect(isAllowedSeed("https://www.lodhagroup.com/")).toBe(true);
  });
  it("crawls MMR pages first and skips other cities", () => {
    expect(urlPriority("https://x.com/projects/thane/amara")).toBe(0);
    expect(urlPriority("https://x.com/projects/pune/abc")).toBe(3);
    expect(urlPriority("https://x.com/projects/abc")).toBe(1);
  });
});
