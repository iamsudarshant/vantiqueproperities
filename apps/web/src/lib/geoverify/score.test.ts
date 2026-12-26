import { describe, expect, it } from "vitest";
import type { GeoJsonPolygonish } from "../geo/osm-match";
import { checkBoundary, checkPincode, clusterObservations, guardNameMatch, PincodeIndex, verify, type Observation } from "./score";

// ~1.1 km square around (19.200, 72.970) and a district square around it.
const taluka: GeoJsonPolygonish = { type: "Polygon", coordinates: [[[72.96, 19.19], [72.98, 19.19], [72.98, 19.21], [72.96, 19.21], [72.96, 19.19]]] };
const district: GeoJsonPolygonish = { type: "Polygon", coordinates: [[[72.8, 19.0], [73.2, 19.0], [73.2, 19.4], [72.8, 19.4], [72.8, 19.0]]] };
const area = { district, local: taluka, localKind: "taluka" as const };

const pins = new PincodeIndex([
  ...Array.from({ length: 6 }, (_, i) => ({ lat: 19.2 + i * 0.001, lng: 72.97, postcode: "400601" })),
  ...Array.from({ length: 6 }, (_, i) => ({ lat: 19.35 + i * 0.001, lng: 73.1, postcode: "400700" })),
]);

const obs = (o: Partial<Observation>): Observation => ({ family: "osm", lat: 19.2, lng: 72.97, ref: "r", method: "m", score: 0.7, ...o });

describe("pincode area check", () => {
  it("is consistent near features carrying the pincode", () => {
    expect(checkPincode(19.2005, 72.9705, "400601", pins).status).toBe("consistent");
  });
  it("is inconsistent far from every one of ≥ 5 features carrying it", () => {
    const r = checkPincode(19.2, 72.97, "400700", pins);
    expect(r.status).toBe("inconsistent");
    expect(r.nearestSameM).toBeGreaterThan(5000);
  });
  it("is unknown without data or in between", () => {
    expect(checkPincode(19.2, 72.97, "999999", pins).status).toBe("unknown");
    expect(checkPincode(19.2, 72.97, null, pins).status).toBe("unknown");
    expect(checkPincode(19.225, 72.97, "400601", pins).status).toBe("unknown"); // ~2.3 km away
  });
});

describe("boundary check", () => {
  it("reports taluka and district containment", () => {
    expect(checkBoundary(19.2, 72.97, area, "400601", pins)).toMatchObject({ insideDistrict: true, insideLocal: true, localKind: "taluka" });
    expect(checkBoundary(19.3, 73.1, area, null, pins)).toMatchObject({ insideDistrict: true, insideLocal: false });
    expect(checkBoundary(18.5, 72.5, area, null, pins).insideDistrict).toBe(false);
    expect(checkBoundary(19.2, 72.97, { district: null, local: null, localKind: null }, null, pins)).toMatchObject({ insideDistrict: null, insideLocal: null, localKind: null });
  });
});

describe("verify (multi-source scoring)", () => {
  const ctx = { area, pincode: "400601", pincodes: pins };
  it("two independent families within 250 m inside the taluka → ≥ 0.85", () => {
    const r = verify([obs({ score: 0.7, ref: "osm" }), obs({ family: "developer_site", lat: 19.2012, score: 0.6, ref: "site" })], ctx);
    expect(r).toHaveLength(1);
    expect(r[0].score).toBeGreaterThanOrEqual(0.85);
    expect(r[0].families).toEqual(["osm", "developer_site"]);
    expect(r[0].primary.ref).toBe("osm"); // OSM geometry is published
  });
  it("two OSM accesses (e.g. Nominatim + extract) are ONE family", () => {
    const r = verify([obs({ ref: "a" }), obs({ ref: "b", method: "nominatim", lat: 19.2005 })], ctx);
    expect(r[0].families).toEqual(["osm"]);
    expect(r[0].score).toBeLessThanOrEqual(0.8);
  });
  it("single strong source + boundary + pincode consistent → 0.75", () => {
    expect(verify([obs({ score: 0.7 })], ctx)[0].score).toBe(0.75);
  });
  it("single source is capped at 0.80", () => {
    expect(verify([obs({ score: 1 })], ctx)[0].score).toBe(0.8);
  });
  it("centroid-only observations never become pins", () => {
    expect(verify([obs({ centroidOnly: true, score: 0.9 })], ctx)).toEqual([]);
  });
  it("outside the district → dropped; outside the taluka → < 0.5", () => {
    expect(verify([obs({ lat: 18.5, lng: 72.5 })], ctx)).toEqual([]);
    expect(verify([obs({ lat: 19.3, lng: 73.1, score: 0.9 })], { ...ctx, pincode: null })[0].score).toBeLessThan(0.5);
  });
  it("pincode contradicted → ≤ 0.50 even with two families", () => {
    const r = verify([obs({}), obs({ family: "wikidata", lat: 19.2005 })], { ...ctx, pincode: "400700" });
    expect(r[0].score).toBeLessThanOrEqual(0.5);
  });
  it("disagreeing clusters are each capped at 0.65", () => {
    const r = verify([obs({ score: 0.8 }), obs({ family: "wikidata", lat: 19.205, score: 0.8, ref: "w" })], ctx);
    expect(r).toHaveLength(2);
    expect(r.every((v) => v.score <= 0.65 && v.clusters === 2)).toBe(true);
  });
  it("clusters by single linkage at 250 m", () => {
    const c = clusterObservations([obs({ lat: 19.2 }), obs({ lat: 19.2018 }), obs({ lat: 19.2036 }), obs({ lat: 19.21 })]);
    expect(c.map((x) => x.length).sort()).toEqual([1, 3]);
  });
});

describe("name-match guards", () => {
  const places = new Set(["TALOJA", "KHARGHAR"]);
  it("a project key that is a locality name is centroid-only", () => {
    const g = guardNameMatch({ score: 0.8, projectKey: "TALOJA", featureKey: "TALOJA", weakName: true, postcodeMatch: true }, places);
    expect(g.centroidOnly).toBe(true);
    expect(g.score).toBeLessThan(0.5);
  });
  it("weak keys need a direct postcode tag and are capped at 0.70", () => {
    expect(guardNameMatch({ score: 0.85, projectKey: "FALCON", featureKey: "FALCON", weakName: true, postcodeMatch: null }, places).score).toBe(0.65);
    expect(guardNameMatch({ score: 0.95, projectKey: "FALCON", featureKey: "FALCON", weakName: true, postcodeMatch: true }, places).score).toBe(0.7);
  });
  it("leaves distinctive names alone", () => {
    expect(guardNameMatch({ score: 0.7, projectKey: "LODHA AMARA", featureKey: "LODHA AMARA", weakName: false, postcodeMatch: null }, places)).toEqual({ score: 0.7, centroidOnly: false, reason: null });
  });
});
