/**
 * Shared DB context for the pin pipelines (OSM, Wikidata, Nominatim): boundaries, pending projects with
 * their registered promoter and taluka, and how widely each name key is used across the registry.
 * Read-only; candidates are written by ./write.ts.
 */
import type { RowDataPacket } from "@/lib/pg-compat";
import { pool } from "../db";
import { nameKey, polygonAreaKm2, type GeoJsonPolygonish, type ProjectForMatch } from "../geo/osm-match";
import { isAreaPin } from "../area-pin";

/** Districts this small (Mumbai City ≈ 70 km², Mumbai Suburban ≈ 450 km²) stand in for a missing taluka boundary. */
export const COMPACT_DISTRICT_KM2 = 600;

export type PendingProject = {
  id: number;
  name: string;
  pincode: string | null;
  districtId: number | null;
  talukaId: number | null;
  derivedStatus: string;
  developerName: string | null;
};

export type MatchContext = {
  districtPolygons: Map<number, GeoJsonPolygonish>;
  talukaPolygons: Map<number, GeoJsonPolygonish>;
  projects: PendingProject[];
  /** name key → distinct registry pincodes using it (all projects, not only pending). */
  pincodesByKey: Map<string, Set<string>>;
};

export const ACTIVE_STATUSES = new Set(["ongoing", "ongoing_extended"]);

export async function loadMatchContext(): Promise<MatchContext> {
  const [bounds] = await pool().query<RowDataPacket[]>(
    "SELECT b.area_id, a.level, b.boundary g FROM geo_boundaries b JOIN geo_areas a ON a.id = b.area_id WHERE a.level IN ('district','taluka')",
  );
  const districtPolygons = new Map<number, GeoJsonPolygonish>();
  const talukaPolygons = new Map<number, GeoJsonPolygonish>();
  for (const b of bounds) (b.level === "district" ? districtPolygons : talukaPolygons).set(Number(b.area_id), JSON.parse(String(b.g)));

  const [rows] = await pool().query<RowDataPacket[]>(
    `SELECT p.id, p.name, p.pincode, p.district_id, p.taluka_id, p.derived_status, p.location_status, p.location_accuracy_m, d.legal_name
       FROM projects p LEFT JOIN developers d ON d.id = p.developer_id`,
  );
  const pincodesByKey = new Map<string, Set<string>>();
  const projects: PendingProject[] = [];
  for (const r of rows) {
    const k = nameKey(String(r.name));
    if (k && r.pincode) {
      const s = pincodesByKey.get(k);
      if (s) s.add(String(r.pincode));
      else pincodesByKey.set(k, new Set([String(r.pincode)]));
    }
    if (r.location_status !== "pending" && (r.location_status === "verified" || !isAreaPin(r.location_accuracy_m))) continue;
    projects.push({
      id: Number(r.id),
      name: String(r.name),
      pincode: r.pincode ? String(r.pincode) : null,
      districtId: r.district_id == null ? null : Number(r.district_id),
      talukaId: r.taluka_id == null ? null : Number(r.taluka_id),
      derivedStatus: String(r.derived_status),
      developerName: r.legal_name ? String(r.legal_name) : null,
    });
  }
  return { districtPolygons, talukaPolygons, projects, pincodesByKey };
}

export function toMatchInput(p: PendingProject, ctx: MatchContext): ProjectForMatch {
  const district = p.districtId == null ? null : (ctx.districtPolygons.get(p.districtId) ?? null);
  const taluka = p.talukaId == null ? null : (ctx.talukaPolygons.get(p.talukaId) ?? null);
  const compact = !taluka && district && polygonAreaKm2(district) < COMPACT_DISTRICT_KM2 ? district : null;
  return {
    projectId: p.id,
    name: p.name,
    pincode: p.pincode,
    districtPolygon: district,
    talukaPolygon: taluka ?? compact,
    localAreaKind: taluka ? "taluka" : compact ? "compact_district" : undefined,
    developerName: p.developerName,
    registryPincodesForKey: ctx.pincodesByKey.get(nameKey(p.name))?.size ?? 1,
  };
}

export async function sourceId(code: string): Promise<number> {
  const [[src]] = await pool().query<RowDataPacket[]>("SELECT id FROM sources WHERE code = ?", [code]);
  if (!src) throw new Error(`Source '${code}' missing: run npm run db:migrate.`);
  return Number(src.id);
}
