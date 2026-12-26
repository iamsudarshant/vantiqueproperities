/**
 * Plain-PostgreSQL geometry storage (no PostGIS). Geometries are stored as GeoJSON text plus helper columns:
 *  - geo_boundaries:   boundary (Multi)Polygon GeoJSON + min_lng, min_lat, max_lng, max_lat (bbox)
 *  - infra_features:   geom GeoJSON + gtype (MySQL ST_GeometryType names: POINT, LINESTRING, …) + lng/lat (POINT only) + bbox
 *  - project_locations: lng, lat
 * SQL does a bbox prefilter on the min/max columns; exact tests (point-in-polygon, distances to lines) run in JS.
 * Coordinates are [lng, lat] (GeoJSON order).
 */
import { pointInPolygon, type GeoJsonPolygonish } from "./osm-match";

export type Geometry =
  | { type: "Point"; coordinates: number[] }
  | { type: "LineString" | "MultiPoint"; coordinates: number[][] }
  | { type: "Polygon" | "MultiLineString"; coordinates: number[][][] }
  | { type: "MultiPolygon"; coordinates: number[][][][] }
  | { type: "GeometryCollection"; geometries: Geometry[] };

export type Bbox4 = [minLng: number, minLat: number, maxLng: number, maxLat: number];

/** Bounding box of any GeoJSON geometry. Throws on an empty geometry. */
export function geoBbox(geo: Geometry): Bbox4 {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const walk = (c: unknown): void => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === "number") {
      const [x, y] = c as number[];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    } else c.forEach(walk);
  };
  if (geo.type === "GeometryCollection") geo.geometries.forEach((g) => walk("coordinates" in g ? g.coordinates : []));
  else walk(geo.coordinates);
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) throw new Error("empty geometry");
  return [minX, minY, maxX, maxY];
}

/** MySQL-style ST_GeometryType name of a GeoJSON geometry (POINT, LINESTRING, MULTIPOLYGON, …). */
export function gtypeOf(geo: Geometry): string {
  return geo.type.toUpperCase();
}

/** Column list and values for infra_features geometry columns (in the order of INFRA_GEOM_COLS). */
export const INFRA_GEOM_COLS = "geom, gtype, lng, lat, min_lng, min_lat, max_lng, max_lat";
export function infraGeomValues(geo: Geometry): [string, string, number | null, number | null, number, number, number, number] {
  const b = geoBbox(geo);
  const pt = geo.type === "Point" ? geo.coordinates : null;
  return [JSON.stringify(geo), gtypeOf(geo), pt ? pt[0] : null, pt ? pt[1] : null, ...b];
}

/** Column list and values for geo_boundaries geometry columns (in the order of BOUNDARY_GEOM_COLS). */
export const BOUNDARY_GEOM_COLS = "boundary, min_lng, min_lat, max_lng, max_lat";
export function boundaryValues(geo: Geometry): [string, number, number, number, number] {
  if (geo.type !== "Polygon" && geo.type !== "MultiPolygon") throw new Error(`boundary must be a (Multi)Polygon, got ${geo.type}`);
  return [JSON.stringify(geo), ...geoBbox(geo)];
}

/**
 * GeoJSON LineString from [lng, lat] coordinates, rounded to 6 decimals with consecutive duplicates dropped
 * (same rules as lines.ts lineWkt). Null for non-finite input or fewer than 2 distinct points.
 */
export function lineGeometry(coords: Array<[number, number]> | number[][]): Geometry | null {
  const pts: number[][] = [];
  for (const [x, y] of coords) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    const p = [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6];
    const last = pts[pts.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) pts.push(p);
  }
  return pts.length >= 2 ? { type: "LineString", coordinates: pts } : null;
}

/** Polygons of a (Multi)Polygon as ring arrays. */
function polygonsOf(geo: GeoJsonPolygonish): number[][][][] {
  return (geo.type === "Polygon" ? [geo.coordinates] : geo.coordinates) as number[][][][];
}

/** Shoelace area (degrees², unsigned) of a ring. */
function ringArea(ring: number[][]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j][0] + ring[i][0]) * (ring[j][1] - ring[i][1]);
  return Math.abs(a / 2);
}

/**
 * A point guaranteed to lie inside a (Multi)Polygon (stand-in for ST_PointOnSurface, used for map labels):
 * on the largest polygon, a horizontal scan line through the middle of its bbox; the midpoint of the widest interior
 * segment (holes respected). Returns null for degenerate input.
 */
export function pointOnSurface(geo: GeoJsonPolygonish): [number, number] | null {
  const polys = polygonsOf(geo).filter((p) => p.length && p[0].length >= 4);
  if (!polys.length) return null;
  const poly = polys.reduce((best, p) => (ringArea(p[0]) > ringArea(best[0]) ? p : best));
  let minY = Infinity, maxY = -Infinity;
  for (const [, y] of poly[0]) {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  // Try the bbox middle first, then nearby lines (a scan line through a vertex can be degenerate).
  for (const f of [0.5, 0.5001, 0.45, 0.55, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
    const y = minY + (maxY - minY) * f;
    const xs: number[] = [];
    for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > y !== yj > y) xs.push(xi + ((y - yi) * (xj - xi)) / (yj - yi));
      }
    }
    xs.sort((a, b) => a - b);
    let best: [number, number] | null = null;
    let width = 0;
    for (let i = 0; i + 1 < xs.length; i += 2) {
      const w = xs[i + 1] - xs[i];
      if (w > width) {
        width = w;
        best = [(xs[i] + xs[i + 1]) / 2, y];
      }
    }
    if (best && width > 0) return best;
  }
  return null;
}

function segmentsCross(a: number[], b: number[], c: number[], d: number[]): boolean {
  const o = (p: number[], q: number[], r: number[]) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  if (o1 !== o2 && o3 !== o4) return true;
  const on = (p: number[], q: number[], r: number[]) =>
    Math.min(p[0], q[0]) <= r[0] && r[0] <= Math.max(p[0], q[0]) && Math.min(p[1], q[1]) <= r[1] && r[1] <= Math.max(p[1], q[1]);
  return (o1 === 0 && on(a, b, c)) || (o2 === 0 && on(a, b, d)) || (o3 === 0 && on(c, d, a)) || (o4 === 0 && on(c, d, b));
}

/** Whether two (Multi)Polygons intersect (share any point) — stand-in for ST_Intersects. */
export function polygonsIntersect(a: GeoJsonPolygonish, b: GeoJsonPolygonish): boolean {
  const ba = geoBbox(a as Geometry), bb = geoBbox(b as Geometry);
  if (ba[0] > bb[2] || bb[0] > ba[2] || ba[1] > bb[3] || bb[1] > ba[3]) return false;
  const pa = polygonsOf(a), pb = polygonsOf(b);
  // One contains a vertex of the other?
  for (const p of pa) for (const ring of p) for (const [x, y] of ring) if (pointInPolygon(x, y, b)) return true;
  for (const p of pb) for (const ring of p) for (const [x, y] of ring) if (pointInPolygon(x, y, a)) return true;
  // Otherwise only crossing edges can make them intersect.
  for (const p of pa) for (const ra of p) for (let i = 1; i < ra.length; i++) {
    const s0 = ra[i - 1], s1 = ra[i];
    const sx0 = Math.min(s0[0], s1[0]), sx1 = Math.max(s0[0], s1[0]), sy0 = Math.min(s0[1], s1[1]), sy1 = Math.max(s0[1], s1[1]);
    if (sx0 > bb[2] || sx1 < bb[0] || sy0 > bb[3] || sy1 < bb[1]) continue;
    for (const q of pb) for (const rb of q) for (let j = 1; j < rb.length; j++) {
      if (segmentsCross(s0, s1, rb[j - 1], rb[j])) return true;
    }
  }
  return false;
}
