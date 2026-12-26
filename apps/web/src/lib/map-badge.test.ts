import { describe, expect, it } from "vitest";
import {
  allSameSpot, badgeKey, developerInitials, isSelfServed, repIndex, repScore, resolveBadges, sameSpot, stackAt, stackSizes, type BadgeRow,
} from "./map-badge";

const pt = (id: number, lng: number, lat: number, name = `P${id}`) => ({
  geometry: { type: "Point" as const, coordinates: [lng, lat] },
  properties: { id, name },
});

describe("badgeKey", () => {
  it("prefers the entity-resolution group, then the promoter, then the project", () => {
    expect(badgeKey(12, 421, 1)).toBe("g:12");
    expect(badgeKey(null, 421, 1)).toBe("d:421");
    expect(badgeKey(undefined, null, 7)).toBe("p:7");
    expect(badgeKey(0, 0, 7)).toBe("p:7");
  });
});

describe("developerInitials", () => {
  it("never falls back to the project name when a developer exists", () => {
    expect(developerInitials("M/S BUILDERS AND DEVELOPERS LLP", "Aditya Heights")).toBe("BD");
    expect(developerInitials("M/S BUILDERS AND DEVELOPERS LLP", "Zenith Tower")).toBe("BD");
    expect(developerInitials(null, "Zenith Tower")).toBe("ZE");
  });
});

describe("resolveBadges", () => {
  const row = (o: Partial<BadgeRow> & { projectId: number }): BadgeRow => ({
    developerId: null, groupId: null, developerName: null, groupName: null, projectName: "X", groupLogo: null, developerLogo: null, ...o,
  });

  it("gives every project of one promoter the same badge", () => {
    const b = resolveBadges([
      row({ projectId: 1, developerId: 421, developerName: "Marathon Realty Pvt Ltd", projectName: "Futurex 2" }),
      row({ projectId: 2, developerId: 421, developerName: "Marathon Realty Pvt Ltd", projectName: "Futurex 3" }),
    ]);
    expect(b.get(1)).toEqual(b.get(2));
    expect(b.get(1)).toEqual({ key: "d:421", ini: "M", logo: null });
  });

  it("unifies spelling variants in one group: group name for initials, one logo for all", () => {
    const b = resolveBadges([
      row({ projectId: 1, developerId: 16, groupId: 2, developerName: "Shree Sai Builders & Developers", groupName: "Shree Sai Builders And Developers" }),
      row({ projectId: 2, developerId: 176, groupId: 2, developerName: "SHREE SAI BUILDERS AND DEVELOPERS", groupName: "Shree Sai Builders And Developers", developerLogo: "/uploads/b.png" }),
      row({ projectId: 3, developerId: 11672, groupId: 2, developerName: "Shree Sai Builders and Developer", groupName: "Shree Sai Builders And Developers", developerLogo: "/uploads/c.png" }),
    ]);
    const all = [1, 2, 3].map((id) => b.get(id));
    expect(new Set(all.map((x) => JSON.stringify(x))).size).toBe(1);
    expect(all[0]).toEqual({ key: "g:2", ini: "SS", logo: "/uploads/b.png" }); // lowest promoter id with a logo
  });

  it("prefers the group's own logo over a member's", () => {
    const b = resolveBadges([
      row({ projectId: 1, developerId: 5, groupId: 9, groupName: "Acme", developerLogo: "/uploads/m.png" }),
      row({ projectId: 2, developerId: 6, groupId: 9, groupName: "Acme", groupLogo: "/uploads/g.png" }),
    ]);
    expect(b.get(1)?.logo).toBe("/uploads/g.png");
    expect(b.get(2)?.logo).toBe("/uploads/g.png");
  });

  it("keeps different legal entities apart (no invented links)", () => {
    const b = resolveBadges([
      row({ projectId: 1, developerId: 7884, developerName: "Marathon Nextegen Realty Ltd" }),
      row({ projectId: 2, developerId: 421, developerName: "Marathon Realty Pvt Ltd" }),
    ]);
    expect(b.get(1)?.key).not.toBe(b.get(2)?.key);
  });
});

describe("isSelfServed", () => {
  it("accepts same-origin paths and listed origins only", () => {
    expect(isSelfServed("/uploads/assets/logos/a.png")).toBe(true);
    expect(isSelfServed("//evil.example/a.png")).toBe(false);
    expect(isSelfServed("https://cdn.example.com/a.png")).toBe(false);
    expect(isSelfServed("https://media.ours.in/a.png", ["https://media.ours.in"])).toBe(true);
    expect(isSelfServed(null)).toBe(false);
  });
});

describe("same-spot grouping", () => {
  it("sameSpot uses a ~1 m tolerance", () => {
    expect(sameSpot([72.828081, 18.994935], [72.828081, 18.994935])).toBe(true);
    expect(sameSpot([72.828081, 18.994935], [72.828085, 18.994931])).toBe(true);
    expect(sameSpot([72.828081, 18.994935], [72.8282, 18.994935])).toBe(false);
  });

  it("stackAt collects every project on the spot, de-duplicated and sorted by name", () => {
    const hits = [
      pt(12459, 72.828081, 18.994935, "Marathon Futurex 2"),
      pt(12458, 72.828081, 18.994935, "Marathon Futurex 1"),
      pt(12459, 72.828081, 18.994935, "Marathon Futurex 2"), // same feature from another tile/layer
      pt(12575, 72.828081, 18.994935, "Marathon Futurex 3"),
      pt(99, 72.83, 18.99, "Neighbour"),
    ];
    expect(stackAt(hits, [72.828081, 18.994935]).map((p) => p.id)).toEqual([12458, 12459, 12575]);
    expect(stackAt(hits, [72.83, 18.99]).map((p) => p.id)).toEqual([99]);
  });

  it("allSameSpot detects clusters that cannot be split by zooming", () => {
    expect(allSameSpot([pt(1, 72.8, 19), pt(2, 72.8, 19), pt(3, 72.800001, 19)])).toBe(true);
    expect(allSameSpot([pt(1, 72.8, 19), pt(2, 72.81, 19)])).toBe(false);
    expect(allSameSpot([])).toBe(false);
  });

  it("stackSizes counts projects per spot and marks one head per stack", () => {
    const s = stackSizes([pt(1, 72.8, 19), pt(2, 72.9, 19), pt(3, 72.8, 19), pt(4, 72.8, 19)]);
    expect(s.map((x) => x.size)).toEqual([3, 1, 3, 3]);
    expect(s.map((x) => x.head)).toEqual([true, true, false, false]);
  });
});

describe("cluster representative score", () => {
  it("max score picks the most widespread developer and round-trips its badge index", () => {
    const a = repScore(3, 17), b = repScore(5, 2), c = repScore(5, 900);
    expect(repIndex(Math.max(a, b))).toBe(2);
    expect(repIndex(Math.max(a, c))).toBe(900);
    expect(repIndex(repScore(20000, 13999))).toBe(13999);
  });
});
