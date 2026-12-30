import "server-only";
/**
 * Agent H - location context and coordinate validation (DB side).
 *
 * - POIs within 2 km from infra_features (Wikidata stations / airports, OSM highways). A bbox prefilter runs in SQL
 *   (lat/lng for points, min/max columns for lines); points use vp_distance_m (haversine), highway LineStrings a
 *   point-to-polyline distance computed in JS from the stored GeoJSON.
 * - Optional schools / hospitals / malls from cached OSM Overpass tiles (see scripts/sources-location-context.ts).
 * - Coordinate validation: the point must fall inside the registration's district polygon and the pincode's district
 *   polygon (geo_boundaries); mismatches go to conflict_log (entity 'project', field 'location').
 *
 * Coordinates: rera_project_details.latitude/longitude when present (MahaRERA filing), else the marketed project's
 * projects.lat/lng (only set once an editor approved or placed it).
 */
import type { RowDataPacket } from "@/lib/pg-compat";
import { query } from "../db";
import { pointInPolygon, type GeoJsonPolygonish } from "../geo/osm-match";
import { bboxAround, haversineM, pointToLineM, type LngLat } from "./geo-math";
import { LAYER_POI, locationFlags, POI_RADIUS_M, POI_STATUSES, poiName, type Area, type OsmPoi, type PoiType } from "./location-rules";
import { inTransaction, logConflict, recordJob } from "./store";
import { hasSitePinSql } from "../area-pin";

export type LocatedRegistration = {
  reraId: string;
  lat: number;
  lng: number;
  coordSource: "rera_project_details" | "projects";
  district: Area | null;
  pincode: string | null;
  pincodeDistrict: Area | null;
};

export async function listLocatedRegistrations(reraIds?: string[]): Promise<LocatedRegistration[]> {
  const filter = reraIds?.length ? `AND r.rera_id IN (${reraIds.map(() => "?").join(",")})` : "";
  const rows = await query<RowDataPacket>(
    `SELECT r.rera_id, d.latitude dlat, d.longitude dlng, p.lat plat, p.lng plng, r.district_id, da.name district_name, r.pincode,
            pc.district_id pin_district_id, pa.name pin_district_name
       FROM rera_registrations r
       LEFT JOIN rera_project_details d ON d.rera_id = r.rera_id
       LEFT JOIN projects p ON p.id = r.project_id AND ${hasSitePinSql()}
       LEFT JOIN geo_areas da ON da.id = r.district_id
       LEFT JOIN pincodes pc ON pc.pincode = r.pincode
       LEFT JOIN geo_areas pa ON pa.id = pc.district_id
      WHERE (d.latitude IS NOT NULL OR p.lat IS NOT NULL) ${filter}
      ORDER BY r.rera_id`,
    reraIds ?? [],
  );
  return rows.map((r) => {
    const fromDetails = r.dlat != null;
    return {
      reraId: r.rera_id,
      lat: Number(fromDetails ? r.dlat : r.plat),
      lng: Number(fromDetails ? r.dlng : r.plng),
      coordSource: fromDetails ? "rera_project_details" : "projects",
      district: r.district_id == null ? null : { id: Number(r.district_id), name: r.district_name },
      pincode: r.pincode,
      pincodeDistrict: r.pin_district_id == null ? null : { id: Number(r.pin_district_id), name: r.pin_district_name },
    };
  });
}

export type Poi = { type: PoiType; name: string; distanceM: number; source: string; ref: string | null };

/** Infra POIs (stations, airports, highways) within 2 km of a point. */
export async function infraPois(lat: number, lng: number, radiusM = POI_RADIUS_M): Promise<Poi[]> {
  const env = bboxAround(lat, lng, radiusM);
  const layers = Object.keys(LAYER_POI);
  const statuses = [...POI_STATUSES];
  const [points, lines] = await Promise.all([
    query<RowDataPacket>(
      `SELECT l.code, f.name, f.status, f.source_ref, s.code src, vp_distance_m(?, ?, f.lat, f.lng) d
         FROM infra_features f JOIN infra_layers l ON l.id = f.layer_id JOIN sources s ON s.id = f.source_id
        WHERE f.gtype = 'POINT' AND f.lat BETWEEN ? AND ? AND f.lng BETWEEN ? AND ?
          AND l.code IN (${layers.map(() => "?").join(",")}) AND f.status IN (${statuses.map(() => "?").join(",")})`,
      [lat, lng, env.s, env.n, env.w, env.e, ...layers, ...statuses],
    ),
    query<RowDataPacket>(
      `SELECT l.code, f.name, f.status, f.source_ref, s.code src, f.props_json, f.geom g
         FROM infra_features f JOIN infra_layers l ON l.id = f.layer_id JOIN sources s ON s.id = f.source_id
        WHERE f.gtype IN ('LINESTRING','MULTILINESTRING')
          AND f.min_lng <= ? AND f.max_lng >= ? AND f.min_lat <= ? AND f.max_lat >= ?
          AND l.code IN (${layers.map(() => "?").join(",")}) AND f.status IN (${statuses.map(() => "?").join(",")})`,
      [env.e, env.w, env.n, env.s, ...layers, ...statuses],
    ),
  ]);
  const out: Poi[] = [];
  for (const p of points) {
    const d = Number(p.d);
    if (d <= radiusM) out.push({ type: LAYER_POI[p.code], name: poiName(p.name, p.status), distanceM: Math.round(d), source: p.src, ref: p.source_ref });
  }
  // Highways: nearest distance per named road (several merged lines can carry the same road).
  const bestLine = new Map<string, Poi>();
  for (const l of lines) {
    const d = Math.min(...lineParts(l.g).map((c) => pointToLineM([lng, lat], c)));
    if (!(d <= radiusM)) continue;
    let ref: string | null = null;
    try {
      ref = (JSON.parse(l.props_json ?? "{}") as { ref?: string }).ref ?? null;
    } catch {
      ref = null;
    }
    const name = poiName(l.name, l.status, ref);
    const prev = bestLine.get(name);
    if (!prev || d < prev.distanceM) bestLine.set(name, { type: LAYER_POI[l.code], name, distanceM: Math.round(d), source: l.src, ref: l.source_ref });
  }
  out.push(...bestLine.values());
  return out.sort((a, b) => a.distanceM - b.distanceM);
}

/** Coordinate arrays of a stored LineString / MultiLineString GeoJSON (empty when unparsable). */
function lineParts(g: string | null): LngLat[][] {
  try {
    const geo = JSON.parse(String(g)) as { type?: string; coordinates?: unknown };
    if (geo.type === "LineString") return [geo.coordinates as LngLat[]];
    if (geo.type === "MultiLineString") return geo.coordinates as LngLat[][];
  } catch {
    /* fall through */
  }
  return [];
}

/** OSM POIs (schools, hospitals, malls) within 2 km, from an already-fetched list. */
export function osmPoisNear(lat: number, lng: number, pois: OsmPoi[], radiusM = POI_RADIUS_M): Poi[] {
  const out: Poi[] = [];
  const seen = new Set<string>();
  for (const p of pois) {
    if (Math.abs(p.lat - lat) > 0.03 || Math.abs(p.lng - lng) > 0.03) continue;
    const d = haversineM([lng, lat], [p.lng, p.lat]);
    if (d > radiusM) continue;
    const key = `${p.type}|${p.name.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type: p.type, name: p.name, distanceM: Math.round(d), source: "osm_overpass", ref: p.ref });
  }
  return out.sort((a, b) => a.distanceM - b.distanceM);
}

/**
 * Replace the location_context rows of one registration for the given sources (other sources are left alone).
 */
export async function writeLocationContext(reraId: string, pois: Poi[], sources: string[]): Promise<number> {
  return inTransaction(async (conn) => {
    if (sources.length) await conn.query(`DELETE FROM location_context WHERE rera_id = ? AND source IN (${sources.map(() => "?").join(",")})`, [reraId, ...sources]);
    const rows = pois.filter((p) => sources.includes(p.source));
    if (rows.length) {
      await conn.query(
        "INSERT INTO location_context (rera_id, poi_type, poi_name, distance_m, source, source_ref, computed_at) VALUES ?",
        [rows.map((p) => [reraId, p.type, p.name.slice(0, 300), p.distanceM, p.source.slice(0, 40), p.ref?.slice(0, 1000) ?? null, new Date()])],
      );
    }
    return rows.length;
  });
}

export type LocationRunStats = {
  located: number;
  withPois: number;
  poiRows: number;
  byType: Record<string, number>;
  flagged: number;
  flagsNew: number;
  failed: { reraId: string; error: string }[];
};

/**
 * Compute location context for located registrations, validate their coordinates, and record the task outcome in
 * pipeline_jobs (phase 5, agent H; 'done' or 'not_found' with the sources checked).
 */
export async function runLocationContext(opts: { reraIds?: string[]; osmPois?: OsmPoi[] | null; log?: (s: string) => void } = {}): Promise<LocationRunStats> {
  const regs = await listLocatedRegistrations(opts.reraIds);
  const stats: LocationRunStats = { located: regs.length, withPois: 0, poiRows: 0, byType: {}, flagged: 0, flagsNew: 0, failed: [] };
  const infraSources = (await query<{ code: string }>(
    `SELECT DISTINCT s.code FROM infra_layers l JOIN sources s ON s.id = l.source_id WHERE l.code IN (${Object.keys(LAYER_POI).map(() => "?").join(",")})`,
    Object.keys(LAYER_POI),
  )).map((r) => r.code);
  const sources = [...infraSources, ...(opts.osmPois ? ["osm_overpass"] : [])];
  const polygonIds = new Set(
    (await query<{ area_id: number }>("SELECT b.area_id FROM geo_boundaries b JOIN geo_areas a ON a.id = b.area_id WHERE a.level = 'district'")).map((r) => Number(r.area_id)),
  );
  for (const [i, r] of regs.entries()) {
    try {
      const infra = await infraPois(r.lat, r.lng);
      const osm = opts.osmPois ? osmPoisNear(r.lat, r.lng, opts.osmPois) : [];
      const pois = [...infra, ...osm];
      const n = await writeLocationContext(r.reraId, pois, sources);
      stats.poiRows += n;
      if (n) stats.withPois++;
      for (const p of pois) stats.byType[p.type] = (stats.byType[p.type] ?? 0) + 1;
      // One job per source family: infra layers (Wikidata stations/airports + OSM highways) and, when run, Overpass POIs.
      await recordJob(null, {
        phase: 5, agent: "H", entityType: "rera", entityId: r.reraId, source: "wikidata", status: infra.length ? "done" : "not_found",
        result: { pois: infra.length, radius_m: POI_RADIUS_M, sources_checked: infraSources, coord_source: r.coordSource },
      });
      if (opts.osmPois) {
        await recordJob(null, {
          phase: 5, agent: "H", entityType: "rera", entityId: r.reraId, source: "osm", status: osm.length ? "done" : "not_found",
          result: { pois: osm.length, radius_m: POI_RADIUS_M, sources_checked: ["osm_overpass"], types: ["school", "hospital", "mall"] },
        });
      }
      const v = await validateCoordinates(r, polygonIds);
      if (v.flags) stats.flagged++;
      stats.flagsNew += v.newCount;
    } catch (e) {
      stats.failed.push({ reraId: r.reraId, error: e instanceof Error ? e.message : String(e) });
    }
    if (opts.log && (i + 1) % 200 === 0) opts.log(`  ${i + 1}/${regs.length} registrations`);
  }
  return stats;
}

/** Validate one registration's coordinates against district polygons; log new conflicts. */
export async function validateCoordinates(r: LocatedRegistration, polygonIds?: Set<number>): Promise<{ flags: number; newCount: number }> {
  const ids = polygonIds ?? new Set(
    (await query<{ area_id: number }>("SELECT b.area_id FROM geo_boundaries b JOIN geo_areas a ON a.id = b.area_id WHERE a.level = 'district'")).map((x) => Number(x.area_id)),
  );
  // bbox prefilter in SQL, exact point-in-polygon in JS.
  const containing = (await query<{ id: number; name: string; boundary: string }>(
    `SELECT a.id, a.name, b.boundary FROM geo_boundaries b JOIN geo_areas a ON a.id = b.area_id
      WHERE a.level = 'district' AND b.min_lng <= ? AND b.max_lng >= ? AND b.min_lat <= ? AND b.max_lat >= ?
      ORDER BY a.id`,
    [r.lng, r.lng, r.lat, r.lat],
  ))
    .filter((a) => pointInPolygon(r.lng, r.lat, JSON.parse(a.boundary) as GeoJsonPolygonish))
    .map((a) => ({ id: Number(a.id), name: a.name }));
  const flags = locationFlags({ reraDistrict: r.district, pincode: r.pincode, pincodeDistrict: r.pincodeDistrict, containing, polygonDistrictIds: ids });
  let newCount = 0;
  for (const f of flags) {
    const isNew = await logConflict(null, {
      entity: "project", entityId: r.reraId, field: "location",
      valueA: f.expected, sourceA: f.expectedSource,
      valueB: `${r.lat.toFixed(6)}, ${r.lng.toFixed(6)}: ${f.found}`, sourceB: r.coordSource === "rera_project_details" ? "rera_project_details.lat_long" : "projects.lat_lng",
    });
    if (isNew) newCount++;
  }
  return { flags: flags.length, newCount };
}

export async function locationCounts(): Promise<{ located: number; withContext: number; rows: number; rrRates: number }> {
  const [[a], [b], [c]] = await Promise.all([
    query<{ n: number }>(
      `SELECT COUNT(*) n FROM rera_registrations r LEFT JOIN rera_project_details d ON d.rera_id = r.rera_id
         LEFT JOIN projects p ON p.id = r.project_id AND ${hasSitePinSql()} WHERE d.latitude IS NOT NULL OR p.lat IS NOT NULL`,
    ),
    query<{ regs: number; n: number }>("SELECT COUNT(DISTINCT rera_id) regs, COUNT(*) n FROM location_context"),
    query<{ n: number }>("SELECT COUNT(*) n FROM ready_reckoner_rates"),
  ]);
  return { located: Number(a.n), withContext: Number(b.regs), rows: Number(b.n), rrRates: Number(c.n) };
}

