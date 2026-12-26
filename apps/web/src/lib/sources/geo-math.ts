/**
 * Pure distance helpers (Agent H). MariaDB 10.4's ST_Distance_Sphere handles points only, so distances to
 * highway LineStrings are computed here: point-to-segment in a local equirectangular projection, which is accurate to
 * well under 1% at 2 km scale. Coordinates are [lng, lat] (GeoJSON order).
 */
export type LngLat = [number, number];

const R = 6_371_008.8; // mean Earth radius, m (same order of magnitude as MariaDB's default sphere)
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function haversineM(a: LngLat, b: LngLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLng = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Shortest distance (m) from a point to a polyline (LineString coordinates). Infinity for an empty line. */
export function pointToLineM(p: LngLat, line: LngLat[]): number {
  if (!line.length) return Infinity;
  if (line.length === 1) return haversineM(p, line[0]);
  const k = Math.cos(rad(p[1]));
  const toXY = (c: LngLat): [number, number] => [rad(c[0] - p[0]) * k * R, rad(c[1] - p[1]) * R];
  let best = Infinity;
  let prev = toXY(line[0]);
  for (let i = 1; i < line.length; i++) {
    const cur = toXY(line[i]);
    const dx = cur[0] - prev[0], dy = cur[1] - prev[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(prev[0] * dx + prev[1] * dy) / len2));
    const d = Math.hypot(prev[0] + t * dx, prev[1] + t * dy);
    if (d < best) best = d;
    prev = cur;
  }
  return best;
}

/** Bounding box (degrees) that contains every point within `m` metres of (lat, lng). */
export function bboxAround(lat: number, lng: number, m: number): { s: number; w: number; n: number; e: number } {
  const dLat = (m / R) * (180 / Math.PI);
  const dLng = dLat / Math.max(0.01, Math.cos(rad(lat)));
  return { s: lat - dLat, w: lng - dLng, n: lat + dLat, e: lng + dLng };
}

/** WKT polygon for a bbox (lon/lat axis order, as stored in infra_features / geo_boundaries). */
export function bboxWkt(b: { s: number; w: number; n: number; e: number }): string {
  const f = (x: number) => x.toFixed(7);
  return `POLYGON((${f(b.w)} ${f(b.s)},${f(b.e)} ${f(b.s)},${f(b.e)} ${f(b.n)},${f(b.w)} ${f(b.n)},${f(b.w)} ${f(b.s)}))`;
}

/** Parse WKT LINESTRING / MULTILINESTRING into coordinate arrays. */
export function parseLinesWkt(wkt: string): LngLat[][] {
  const body = wkt.trim().replace(/^(MULTI)?LINESTRING\s*/i, "");
  const parts = body.match(/\(([^()]+)\)/g) ?? [];
  return parts.map((p) =>
    p
      .slice(1, -1)
      .split(",")
      .map((pair) => pair.trim().split(/\s+/).map(Number) as LngLat)
      .filter((c) => c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])),
  );
}
