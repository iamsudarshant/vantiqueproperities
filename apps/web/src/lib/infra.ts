/** Row → GeoJSON mapping for /api/infra (pure; unit-tested). */

export type InfraRow = {
  id: number;
  name: string | null;
  status: string;
  expected_year: number | null;
  gtype: string;
  x: number | string | null;
  y: number | string | null;
  g: string | null;
  source_ref: string | null;
  road_ref: string | null;
};

export type InfraPointFeature = {
  type: "Feature";
  id: number;
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: { name: string; status: string; year: number | null; ref: string | null };
};

export type InfraLineFeature = {
  type: "Feature";
  id: number;
  geometry: { type: "LineString"; coordinates: Array<[number, number]> };
  properties: { name: string; ref: string | null; status: string; source: string | null };
};

/** Point layers keep their original contract: {name, status, year, ref = source URL}. */
export function pointFeature(r: InfraRow): InfraPointFeature | null {
  const x = Number(r.x), y = Number(r.y);
  if (r.x == null || r.y == null || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  return {
    type: "Feature",
    id: Number(r.id),
    geometry: { type: "Point", coordinates: [x, y] },
    properties: { name: r.name ?? "Unnamed", status: r.status, year: r.expected_year == null ? null : Number(r.expected_year), ref: r.source_ref },
  };
}

/** Line layers (highways): {name, ref = road number such as "NH48", status, source = OSM way URL}. */
export function lineFeature(r: InfraRow): InfraLineFeature | null {
  if (!r.g) return null;
  let geom: { type?: string; coordinates?: unknown };
  try {
    geom = JSON.parse(r.g);
  } catch {
    return null;
  }
  if (geom.type !== "LineString" || !Array.isArray(geom.coordinates) || geom.coordinates.length < 2) return null;
  const ref = r.road_ref && r.road_ref !== "null" ? r.road_ref : null;
  return {
    type: "Feature",
    id: Number(r.id),
    geometry: { type: "LineString", coordinates: geom.coordinates as Array<[number, number]> },
    properties: { name: r.name ?? ref ?? "Unnamed road", ref, status: r.status, source: r.source_ref },
  };
}

export type InfraCollection = { type: "FeatureCollection"; features: Array<InfraPointFeature | InfraLineFeature> };

/** Published features of one layer. Points keep the original contract; LineStrings (highways) get {name, ref, status, source}. */
export async function infraLayer(code: string): Promise<InfraCollection> {
  const { query } = await import("./db");
  const rows = await query<InfraRow>(
    `SELECT f.id, f.name, f.status, f.expected_year, f.gtype,
            CASE WHEN f.gtype = 'POINT' THEN f.lng END x,
            CASE WHEN f.gtype = 'POINT' THEN f.lat END y,
            CASE WHEN f.gtype = 'POINT' THEN NULL ELSE f.geom END g,
            f.source_ref, JSON_UNQUOTE(JSON_EXTRACT(f.props_json, '$.ref')) road_ref
       FROM infra_features f JOIN infra_layers l ON l.id = f.layer_id
      WHERE l.code = ? AND l.is_published = 1 AND f.status <> 'unknown'
      ORDER BY f.id`,
    [code],
  );
  const features = rows.flatMap((r) => {
    const f = r.gtype === "POINT" ? pointFeature(r) : lineFeature(r);
    return f ? [f] : [];
  });
  return { type: "FeatureCollection", features };
}
