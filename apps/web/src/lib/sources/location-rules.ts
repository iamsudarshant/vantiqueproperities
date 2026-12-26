/**
 * Pure rules for Agent H: coordinate validation decisions, infra-layer → POI type mapping, and Overpass POIs.
 */
import type { OverpassElement } from "../geo/overpass";

export const POI_RADIUS_M = 2000;

export type PoiType = "rail_station" | "metro_station" | "airport" | "school" | "hospital" | "highway" | "mall" | "other";

/** infra_layers.code → location_context.poi_type (layers not listed are not POIs). */
export const LAYER_POI: Record<string, PoiType> = {
  rail_station: "rail_station",
  metro_station: "metro_station",
  airport: "airport",
  highway: "highway",
};

/** Feature statuses used for location context (proposed / unknown are not shown as nearby). */
export const POI_STATUSES = ["operational", "under_construction"] as const;

export function poiName(name: string | null, status: string, ref?: string | null): string {
  const base = [name, ref && (!name || !name.includes(ref)) ? ref : null].filter(Boolean).join(" ") || "Unnamed";
  return status === "under_construction" ? `${base} (under construction)` : base;
}

/* ---------------- Overpass: schools, hospitals, malls ---------------- */

export function overpassPoiQuery(bbox: string): string {
  return `[out:json][timeout:120];
(
  nwr["amenity"~"^(school|hospital)$"]["name"](${bbox});
  nwr["shop"="mall"]["name"](${bbox});
);
out center tags;`;
}

export type OsmPoi = { type: Extract<PoiType, "school" | "hospital" | "mall">; name: string; lat: number; lng: number; ref: string };

export function osmPoiFromElement(e: OverpassElement): OsmPoi | null {
  const lat = e.lat ?? e.center?.lat;
  const lng = e.lon ?? e.center?.lon;
  const name = e.tags?.name?.trim();
  if (lat == null || lng == null || !name) return null;
  const type = e.tags?.amenity === "school" ? "school" : e.tags?.amenity === "hospital" ? "hospital" : e.tags?.shop === "mall" ? "mall" : null;
  if (!type) return null;
  return { type, name: name.slice(0, 300), lat, lng, ref: `https://www.openstreetmap.org/${e.type}/${e.id}` };
}

/* ---------------- Coordinate validation ---------------- */

export type Area = { id: number; name: string };
export type LocationCheckInput = {
  reraDistrict: Area | null;
  pincode: string | null;
  pincodeDistrict: Area | null;
  /** District polygons that contain the point. */
  containing: Area[];
  /** Districts for which a boundary polygon is on file (a check is only possible for these). */
  polygonDistrictIds: Set<number>;
};
export type LocationFlag = { check: "district" | "pincode" | "outside"; expected: string; expectedSource: string; found: string };

/**
 * Decide which location flags to raise. A check is made only when the expected district has a polygon on file;
 * nothing is flagged when the data needed to decide is missing.
 */
export function locationFlags(i: LocationCheckInput): LocationFlag[] {
  const inside = (a: Area) => i.containing.some((c) => c.id === a.id);
  const foundText = i.containing.length ? `inside ${i.containing.map((c) => c.name).join(" / ")}` : "outside every district boundary on file";
  const out: LocationFlag[] = [];
  const reraCheckable = i.reraDistrict && i.polygonDistrictIds.has(i.reraDistrict.id);
  const pinCheckable = i.pincodeDistrict && i.polygonDistrictIds.has(i.pincodeDistrict.id);
  if (!i.containing.length && (reraCheckable || pinCheckable)) {
    const exp = (reraCheckable ? i.reraDistrict : i.pincodeDistrict)!;
    out.push({ check: "outside", expected: `district ${exp.name}`, expectedSource: reraCheckable ? "maharera:district" : `pincode:${i.pincode}`, found: foundText });
    return out;
  }
  if (reraCheckable && !inside(i.reraDistrict!)) {
    out.push({ check: "district", expected: `district ${i.reraDistrict!.name}`, expectedSource: "maharera:district", found: foundText });
  }
  if (pinCheckable && !inside(i.pincodeDistrict!) && i.pincodeDistrict!.id !== i.reraDistrict?.id) {
    out.push({ check: "pincode", expected: `pincode ${i.pincode} → district ${i.pincodeDistrict!.name}`, expectedSource: `pincode:${i.pincode}`, found: foundText });
  }
  return out;
}
