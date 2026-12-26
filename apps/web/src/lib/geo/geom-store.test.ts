import { describe, expect, it } from "vitest";
import { boundaryValues, geoBbox, infraGeomValues, lineGeometry, pointOnSurface, polygonsIntersect } from "./geom-store";
import { pointInPolygon } from "./osm-match";

const square = (x0: number, y0: number, s: number) => ({
  type: "Polygon" as const,
  coordinates: [[[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]]],
});

describe("geoBbox / insert values", () => {
  it("computes the bbox of nested coordinates", () => {
    expect(geoBbox({ type: "MultiLineString", coordinates: [[[72, 19], [73, 18.5]], [[72.5, 20], [71.9, 19.2]]] })).toEqual([71.9, 18.5, 73, 20]);
    expect(() => geoBbox({ type: "LineString", coordinates: [] })).toThrow();
  });
  it("builds infra_features values for points and lines", () => {
    expect(infraGeomValues({ type: "Point", coordinates: [72.8, 19.1] })).toEqual(['{"type":"Point","coordinates":[72.8,19.1]}', "POINT", 72.8, 19.1, 72.8, 19.1, 72.8, 19.1]);
    const l = infraGeomValues({ type: "LineString", coordinates: [[72, 19], [73, 20]] });
    expect(l.slice(1)).toEqual(["LINESTRING", null, null, 72, 19, 73, 20]);
  });
  it("builds geo_boundaries values and rejects non-polygons", () => {
    expect(boundaryValues(square(72, 19, 1)).slice(1)).toEqual([72, 19, 73, 20]);
    expect(() => boundaryValues({ type: "Point", coordinates: [1, 2] })).toThrow();
  });
});

describe("lineGeometry", () => {
  it("rounds and dedupes like lineWkt", () => {
    expect(lineGeometry([[72.12345678, 19], [72.12345678, 19], [72.2, 19.1]])).toEqual({ type: "LineString", coordinates: [[72.123457, 19], [72.2, 19.1]] });
    expect(lineGeometry([[72, 19], [72, 19]])).toBeNull();
    expect(lineGeometry([[NaN, 19], [72, 19]])).toBeNull();
  });
});

describe("pointOnSurface", () => {
  it("returns an interior point, also for concave shapes and holes", () => {
    // U shape: the bbox centre (1.5, 1.5) is outside the polygon.
    const u = { type: "Polygon" as const, coordinates: [[[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3], [0, 0]]] };
    const p = pointOnSurface(u)!;
    expect(pointInPolygon(p[0], p[1], u)).toBe(true);
    const holed = { type: "Polygon" as const, coordinates: [square(0, 0, 4).coordinates[0], [[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]] };
    const q = pointOnSurface(holed)!;
    expect(pointInPolygon(q[0], q[1], holed)).toBe(true);
  });
  it("uses the largest polygon of a MultiPolygon", () => {
    const mp = { type: "MultiPolygon" as const, coordinates: [square(0, 0, 0.1).coordinates, square(10, 10, 2).coordinates] };
    const p = pointOnSurface(mp)!;
    expect(p[0]).toBeGreaterThan(10);
  });
});

describe("polygonsIntersect", () => {
  it("detects overlap, containment and disjointness", () => {
    expect(polygonsIntersect(square(0, 0, 2), square(1, 1, 2))).toBe(true);
    expect(polygonsIntersect(square(0, 0, 4), square(1, 1, 1))).toBe(true);
    expect(polygonsIntersect(square(1, 1, 1), square(0, 0, 4))).toBe(true);
    expect(polygonsIntersect(square(0, 0, 1), square(5, 5, 1))).toBe(false);
    // Crossing plus sign: no vertex of either inside the other.
    const h = { type: "Polygon" as const, coordinates: [[[0, 1], [3, 1], [3, 2], [0, 2], [0, 1]]] };
    const v = { type: "Polygon" as const, coordinates: [[[1, 0], [2, 0], [2, 3], [1, 3], [1, 0]]] };
    expect(polygonsIntersect(h, v)).toBe(true);
  });
});
