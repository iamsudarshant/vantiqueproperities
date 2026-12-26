import { describe, expect, it } from "vitest";
import {
  classifyOsmTags,
  clusterFeatures,
  developerMatches,
  developerTokens,
  fullKey,
  indexFeatures,
  isSpecificEnough,
  isWeakKey,
  matchProject,
  nameKey,
  pointInPolygon,
  polygonAreaKm2,
  PostcodeGrid,
  scoreBand,
  type OsmFeature,
} from "./osm-match";

const square = { type: "Polygon" as const, coordinates: [[[72.8, 19.0], [72.9, 19.0], [72.9, 19.1], [72.8, 19.1], [72.8, 19.0]]] };
const westHalf = { type: "Polygon" as const, coordinates: [[[72.8, 19.0], [72.85, 19.0], [72.85, 19.1], [72.8, 19.1], [72.8, 19.0]]] };
const f = (o: Partial<OsmFeature>): OsmFeature => ({
  osmType: "way", osmId: 1, name: "X", lat: 19.05, lng: 72.84, kind: "building", postcode: null, ...o,
});

describe("nameKey", () => {
  it("drops phase/wing/building noise", () => {
    expect(nameKey("Lodha Amara Tower 3 - Phase II")).toBe("LODHA AMARA");
    expect(nameKey("ADITYA HEIGHTS BLDG NO. 2")).toBe("ADITYA HEIGHTS");
  });
  it("handles tower / phase / wing / part / sector qualifiers", () => {
    expect(nameKey("Lodha Sterling - Tower C")).toBe("LODHA STERLING");
    expect(nameKey("Rustomjee Urbania Wing A and B")).toBe("RUSTOMJEE URBANIA");
    expect(nameKey("Navkar Hills River Bay View-Part-1")).toBe("NAVKAR HILLS RIVER BAY VIEW");
    expect(nameKey("Veena Samrajya-Sector-VIII")).toBe("VEENA SAMRAJYA");
    expect(nameKey("KANAKIA FUTURE CITY E")).toBe("KANAKIA FUTURE CITY");
    expect(nameKey("Hiranandani Estate Phase 2 / Tower A1")).toBe("HIRANANDANI ESTATE");
    expect(nameKey("GAURI GANPATI CO. OPERATIVE HOUSING SOCIETY LTD")).toBe("GAURI GANPATI");
    expect(nameKey("Three Sixty West (Tower B)")).toBe("THREE SIXTY WEST");
  });
  it("keeps the qualifier in the full key", () => {
    expect(fullKey("Lodha Sterling - Tower C")).toBe("LODHA STERLING TOWER C");
  });
});

describe("specificity", () => {
  it("rejects generic and short names", () => {
    expect(isSpecificEnough(nameKey("SAI DARSHAN CHS"))).toBe(false);
    expect(isSpecificEnough(nameKey("OM SAI RESIDENCY"))).toBe(false);
    expect(isSpecificEnough(nameKey("OPUS"))).toBe(false);
    expect(isSpecificEnough(nameKey("Royal Bliss"))).toBe(true);
  });
  it("flags one-word keys as weak", () => {
    expect(isWeakKey("CONTINENTAL")).toBe(true);
    expect(isWeakKey("ROYAL BLISS")).toBe(true);
    expect(isWeakKey("RUSTOMJEE URBANIA")).toBe(false);
  });
});

describe("developer names", () => {
  it("keeps distinctive tokens only", () => {
    expect(developerTokens("M/s. Lodha Developers Ltd")).toEqual(["LODHA"]);
    expect(developerTokens("KANAKIA FUTURE REALTY PRIVATE LIMITED")).toEqual(["KANAKIA", "FUTURE"]);
  });
  it("matches against operator/owner/brand tags", () => {
    expect(developerMatches("Lodha Developers Limited", ["Lodha Group"])).toBe(true);
    expect(developerMatches("Lodha Developers Limited", ["Godrej Properties"])).toBe(false);
    expect(developerMatches("Lodha Developers Limited", [])).toBe(null);
  });
});

describe("OSM tag classification", () => {
  it("excludes non-project buildings", () => {
    expect(classifyOsmTags({ building: "apartments", name: "A" })).toBe("building");
    expect(classifyOsmTags({ building: "yes", amenity: "place_of_worship" })).toBe("other");
    expect(classifyOsmTags({ building: "temple" })).toBe("other");
    expect(classifyOsmTags({ building: "hotel" })).toBe("other");
    expect(classifyOsmTags({ building: "yes", tourism: "hotel" })).toBe("other");
    expect(classifyOsmTags({ landuse: "residential" })).toBe("landuse");
  });
});

describe("pointInPolygon", () => {
  it("works for polygons", () => {
    expect(pointInPolygon(72.85, 19.05, square)).toBe(true);
    expect(pointInPolygon(73.5, 19.05, square)).toBe(false);
  });
});

describe("polygonAreaKm2", () => {
  it("approximates area at MMR latitudes", () => {
    // 0.1° × 0.1° at 19° N ≈ 10.5 km × 11.06 km
    expect(polygonAreaKm2(square)).toBeGreaterThan(110);
    expect(polygonAreaKm2(square)).toBeLessThan(122);
  });
});

describe("clusterFeatures", () => {
  it("merges towers of one complex and keeps distant namesakes apart", () => {
    const c = clusterFeatures([f({ osmId: 1 }), f({ osmId: 2, lat: 19.052 }), f({ osmId: 3, lat: 19.09 })]);
    expect(c.map((x) => x.length).sort()).toEqual([1, 2]);
  });
});

describe("PostcodeGrid", () => {
  it("reports nearby postcode consensus", () => {
    const g = new PostcodeGrid([
      { lat: 19.05, lng: 72.84, postcode: "400601" },
      { lat: 19.051, lng: 72.841, postcode: "400601" },
      { lat: 19.2, lng: 72.84, postcode: "400001" },
    ]);
    expect(g.consensus(19.0505, 72.8405, "400601").match).toBe(true);
    expect(g.consensus(19.0505, 72.8405, "400002").match).toBe(false);
    expect(g.consensus(19.3, 72.84, "400601").match).toBe(null);
  });
});

describe("matchProject", () => {
  const base = { projectId: 7, pincode: "400601", districtPolygon: square };

  it("scores a unique in-district match with matching postcode as high", () => {
    const idx = indexFeatures([f({ name: "Rustomjee Urbania", postcode: "400601" })]);
    const [c] = matchProject({ ...base, name: "RUSTOMJEE URBANIA" }, idx);
    expect(c.score).toBe(0.85);
    expect(scoreBand(c.score)).toBe("high");
    expect(c.sourceRef).toBe("https://www.openstreetmap.org/way/1");
    expect(c.evidence.postcodeMatch).toBe(true);
  });

  it("puts a unique name inside the right taluka exactly at the publish gate, below bulk approval", () => {
    const idx = indexFeatures([f({ name: "Rustomjee Urbania" })]);
    const [c] = matchProject({ ...base, name: "Rustomjee Urbania", talukaPolygon: square }, idx);
    expect(c.score).toBe(0.7);
    expect(scoreBand(c.score)).toBe("medium");
  });

  it("keeps a name-only match (district only, no taluka/postcode/developer) below the 0.70 gate", () => {
    const idx = indexFeatures([f({ name: "Rustomjee Urbania" })]);
    const [c] = matchProject({ ...base, pincode: null, name: "Rustomjee Urbania" }, idx);
    expect(c.score).toBe(0.6);
    expect(c.score).toBeLessThan(0.7);
  });

  it("caps ambiguous sites and weak keys below the gate even with a taluka match", () => {
    const two = indexFeatures([f({ osmId: 1, name: "Rustomjee Urbania" }), f({ osmId: 2, name: "Rustomjee Urbania", lat: 19.09 })]);
    const cands = matchProject({ ...base, name: "Rustomjee Urbania", talukaPolygon: square, developerName: "Rustomjee" }, two);
    expect(cands).toHaveLength(2);
    for (const c of cands) expect(c.score).toBeLessThanOrEqual(0.65);
    const weak = indexFeatures([f({ name: "Continental" })]);
    expect(matchProject({ ...base, name: "CONTINENTAL", talukaPolygon: square }, weak)[0].score).toBeLessThanOrEqual(0.65);
  });

  it("penalises a postcode mismatch", () => {
    const idx = indexFeatures([f({ name: "Rustomjee Urbania", postcode: "400001" })]);
    expect(matchProject({ ...base, name: "Rustomjee Urbania" }, idx)[0].score).toBe(0.3);
  });

  it("uses nearby postcodes and the taluka boundary", () => {
    const idx = indexFeatures([f({ name: "Rustomjee Urbania" })]);
    const grid = new PostcodeGrid([
      { lat: 19.0505, lng: 72.8405, postcode: "400601" },
      { lat: 19.0495, lng: 72.8395, postcode: "400601" },
    ]);
    const [c] = matchProject({ ...base, name: "Rustomjee Urbania", talukaPolygon: square }, idx, { postcodes: grid });
    expect(c.score).toBe(0.85);
    expect(c.evidence.nearbyPostcode).toEqual({ match: true, samples: 2 });
    const eastOnly = { ...base, name: "Rustomjee Urbania", talukaPolygon: { ...westHalf, coordinates: [[[72.85, 19.0], [72.9, 19.0], [72.9, 19.1], [72.85, 19.1], [72.85, 19.0]]] } };
    expect(matchProject(eastOnly, idx)[0].score).toBe(0.35);
  });

  it("adds a developer-tag bonus", () => {
    const idx = indexFeatures([f({ name: "Lodha Amara", developerNames: ["Lodha Group"] })]);
    const [c] = matchProject({ ...base, name: "Lodha Amara Tower 12", developerName: "Lodha Developers Limited" }, idx);
    expect(c.evidence.developerMatch).toBe(true);
    expect(c.score).toBe(0.75);
  });

  it("treats several towers of one complex as one site and prefers the exact tower", () => {
    const idx = indexFeatures([
      f({ osmId: 1, name: "Lodha Sterling Tower A", lat: 19.05 }),
      f({ osmId: 2, name: "Lodha Sterling Tower B", lat: 19.0505 }),
      f({ osmId: 3, name: "Lodha Sterling Tower C", lat: 19.051 }),
      f({ osmId: 4, name: "Lodha Sterling Tower D", lat: 19.0515 }),
    ]);
    const cands = matchProject({ ...base, name: "Lodha Sterling - Tower C" }, idx);
    expect(cands).toHaveLength(1);
    expect(cands[0].sourceRef).toBe("https://www.openstreetmap.org/way/3");
    expect(cands[0].evidence.featuresInSite).toBe(4);
    expect(cands[0].score).toBe(0.65); // name-only: capped below the gate
  });

  it("penalises names registered in several pincodes", () => {
    const idx = indexFeatures([f({ name: "Rustomjee Urbania" })]);
    expect(matchProject({ ...base, name: "Rustomjee Urbania", registryPincodesForKey: 3, talukaPolygon: square }, idx)[0].score).toBe(0.55);
  });

  it("drops matches outside the district and ambiguous or generic names", () => {
    expect(matchProject({ ...base, name: "Rustomjee Urbania" }, indexFeatures([f({ name: "Rustomjee Urbania", lng: 73.5 })]))).toEqual([]);
    const many = indexFeatures([1, 2, 3, 4].map((i) => f({ osmId: i, name: "Hiranandani Meadows", lat: 19.0 + i * 0.02 })));
    expect(matchProject({ ...base, name: "Hiranandani Meadows" }, many)).toEqual([]);
    expect(matchProject({ ...base, name: "SAI RESIDENCY" }, indexFeatures([f({ name: "Sai Residency" })]))).toEqual([]);
  });

  it("counts a developer tag naming the brand in the project name (SPV promoter) as corroboration", () => {
    const idx = indexFeatures([f({ name: "Piramal Revanta", developerNames: ["Piramal Realty"] })]);
    const [c] = matchProject({ ...base, pincode: null, name: "Piramal Revanta - Tower 1", developerName: "PRL Developers Private Limited" }, idx);
    expect(c.evidence.developerMatch).toBe(false);
    expect(c.evidence.brandMatch).toBe(true);
    expect(c.score).toBe(0.7);
  });

  it("reports a compact district standing in for the taluka", () => {
    const idx = indexFeatures([f({ name: "Kohinoor Square" })]);
    const [c] = matchProject({ ...base, name: "Kohinoor Square Phase 1", talukaPolygon: square, localAreaKind: "compact_district" }, idx);
    expect(c.evidence.localAreaKind).toBe("compact_district");
    expect(c.score).toBe(0.7);
  });

  it("matches alternative names and non-OSM refs", () => {
    const idx = indexFeatures([f({ name: "Palais Royale", altNames: ["Shrikant Chinai Towers"], ref: "https://www.wikidata.org/wiki/Q1" })]);
    const [c] = matchProject({ ...base, name: "Shrikant Chinai Towers" }, idx);
    expect(c.sourceRef).toBe("https://www.wikidata.org/wiki/Q1");
  });

  it("ignores place/other features", () => {
    expect(matchProject({ ...base, name: "Kharghar Valley" }, indexFeatures([f({ name: "Kharghar Valley", kind: "other" })]))).toEqual([]);
  });
});
