/**
 * Multi-source pin verification (pure, unit-tested). See docs/GEOVERIFY.md.
 *
 * Every source proposes "observations" (a point + its own per-source score). Observations of one project are
 * clustered at 250 m; agreement between INDEPENDENT source families (OSM, Wikidata, the developer's official
 * site) plus a boundary check (taluka polygon, pincode area) decides the final score:
 *
 *   ≥ 2 families within 250 m, inside the taluka (or compact district) and pincode not contradicted → ≥ 0.85
 *   ≥ 2 families within 250 m, boundary not confirmed                                                → ≤ 0.80
 *   1 family (e.g. a unique exact OSM name match inside the taluka)                                  → its own score, ≤ 0.80
 *     +0.05 when the pincode-area check is consistent (so 0.70 → 0.75)
 *   pincode area contradicted                                                                       → ≤ 0.50
 *   outside the taluka                                                                              → ≤ 0.45
 *   outside the district                                                                            → dropped
 *   clusters that disagree (> 250 m apart)                                                          → each ≤ 0.65 (review)
 *   locality / pincode / centroid-only observations                                                 → never a pin (dropped)
 *
 * Nominatim/Photon/Overpass are all OpenStreetMap: they are ONE family, never "independent" of each other.
 */
import { distanceM, pointInPolygon, type GeoJsonPolygonish } from "../geo/osm-match";

export const AGREE_M = 250;
export const VERSION = "geoverify-v1";

export type SourceFamily = "osm" | "wikidata" | "developer_site";

export type Observation = {
  family: SourceFamily;
  lat: number;
  lng: number;
  /** Canonical URL of the evidence (OSM element, Wikidata item, developer page). */
  ref: string;
  /** How the point was obtained, e.g. osm_extract_name_match, wikidata_name_match, site_schema_geo, site_map_embed. */
  method: string;
  /** The source's own score (osm-match `matchProject` score, or the site extractor's). */
  score: number;
  /** A locality / pincode / city centroid: corroborates nothing and is never published as a pin. */
  centroidOnly?: boolean;
  /** Existing location_candidates row this observation came from (for merging). */
  candidateId?: number;
  evidence?: Record<string, unknown>;
};

/* ---------------------------------------------------------------------------------------------- */
/* Boundary checks                                                                                 */
/* ---------------------------------------------------------------------------------------------- */

export type PincodeCheck = { status: "consistent" | "inconsistent" | "unknown"; nearestSameM: number | null; samples: number };

/**
 * Postcode points (OSM features carrying addr:postcode) grouped by pincode. Used to check that a point lies in
 * the area where that pincode is actually used - never to place a pin.
 */
export class PincodeIndex {
  private readonly byCode = new Map<string, Array<{ lat: number; lng: number }>>();
  constructor(points: Array<{ lat: number; lng: number; postcode: string }>) {
    for (const p of points) {
      const list = this.byCode.get(p.postcode);
      if (list) list.push({ lat: p.lat, lng: p.lng });
      else this.byCode.set(p.postcode, [{ lat: p.lat, lng: p.lng }]);
    }
  }
  points(pincode: string): Array<{ lat: number; lng: number }> {
    return this.byCode.get(pincode) ?? [];
  }
}

/** Thresholds: within 1.5 km of a feature tagged with the pincode = consistent; > 5 km from all of ≥ 5 such features = inconsistent. */
export const PINCODE_NEAR_M = 1500;
export const PINCODE_FAR_M = 5000;
export const PINCODE_MIN_SAMPLES = 5;

export function checkPincode(lat: number, lng: number, pincode: string | null, idx: PincodeIndex): PincodeCheck {
  if (!pincode) return { status: "unknown", nearestSameM: null, samples: 0 };
  const pts = idx.points(pincode);
  if (!pts.length) return { status: "unknown", nearestSameM: null, samples: 0 };
  let best = Infinity;
  for (const p of pts) best = Math.min(best, distanceM(lat, lng, p.lat, p.lng));
  const nearestSameM = Math.round(best);
  if (best <= PINCODE_NEAR_M) return { status: "consistent", nearestSameM, samples: pts.length };
  if (pts.length >= PINCODE_MIN_SAMPLES && best > PINCODE_FAR_M) return { status: "inconsistent", nearestSameM, samples: pts.length };
  return { status: "unknown", nearestSameM, samples: pts.length };
}

export type AreaPolygons = {
  district: GeoJsonPolygonish | null;
  /** Taluka polygon, or a compact district standing in for it (Mumbai City / Suburban have no taluka relation). */
  local: GeoJsonPolygonish | null;
  localKind: "taluka" | "compact_district" | null;
};

export type BoundaryVerdict = { insideDistrict: boolean | null; insideLocal: boolean | null; localKind: AreaPolygons["localKind"]; pincode: PincodeCheck };

export function checkBoundary(lat: number, lng: number, area: AreaPolygons, pincode: string | null, idx: PincodeIndex): BoundaryVerdict {
  return {
    insideDistrict: area.district ? pointInPolygon(lng, lat, area.district) : null,
    insideLocal: area.local ? pointInPolygon(lng, lat, area.local) : null,
    localKind: area.local ? area.localKind : null,
    pincode: checkPincode(lat, lng, pincode, idx),
  };
}

/* ---------------------------------------------------------------------------------------------- */
/* Combining observations                                                                          */
/* ---------------------------------------------------------------------------------------------- */

export type Verified = {
  lat: number;
  lng: number;
  score: number;
  /** The observation whose point is published (OSM geometry preferred). */
  primary: Observation;
  /** Every observation within AGREE_M of the cluster. */
  members: Observation[];
  families: SourceFamily[];
  boundary: BoundaryVerdict;
  /** Number of disagreeing clusters for the project (1 = all sources agree). */
  clusters: number;
  reasons: string[];
};

const FAMILY_RANK: Record<SourceFamily, number> = { osm: 0, wikidata: 1, developer_site: 2 };

/** Single-linkage clustering at `radiusM`. */
export function clusterObservations(obs: Observation[], radiusM = AGREE_M): Observation[][] {
  const clusters: Observation[][] = [];
  for (const o of obs) {
    const hits = clusters.filter((c) => c.some((x) => distanceM(o.lat, o.lng, x.lat, x.lng) <= radiusM));
    if (!hits.length) clusters.push([o]);
    else {
      const merged = [...hits.flat(), o];
      for (const h of hits) clusters.splice(clusters.indexOf(h), 1);
      clusters.push(merged);
    }
  }
  return clusters;
}

const round2 = (x: number) => Math.round(x * 100) / 100;

export function verify(
  observations: Observation[],
  ctx: { area: AreaPolygons; pincode: string | null; pincodes: PincodeIndex },
): Verified[] {
  const usable = observations.filter((o) => !o.centroidOnly && Number.isFinite(o.lat) && Number.isFinite(o.lng));
  const clusters = clusterObservations(usable);
  const out: Verified[] = [];
  for (const members of clusters) {
    const primary = [...members].sort((a, b) => FAMILY_RANK[a.family] - FAMILY_RANK[b.family] || b.score - a.score)[0];
    const boundary = checkBoundary(primary.lat, primary.lng, ctx.area, ctx.pincode, ctx.pincodes);
    const reasons: string[] = [];
    if (boundary.insideDistrict === false) continue; // never a pin outside the registered district
    const families = [...new Set(members.map((m) => m.family))].sort((a, b) => FAMILY_RANK[a] - FAMILY_RANK[b]);
    const best = Math.max(...members.map((m) => m.score));
    const pinOk = boundary.pincode.status !== "inconsistent";
    const areaConfirmed = boundary.insideLocal === true || (boundary.insideLocal === null && boundary.pincode.status === "consistent");

    let score: number;
    if (families.length >= 2 && areaConfirmed && pinOk) {
      score = Math.min(0.95, Math.max(0.85, best + 0.15));
      reasons.push(`${families.length} independent sources agree within ${AGREE_M} m inside the expected area`);
    } else if (families.length >= 2) {
      score = Math.min(0.8, best + 0.1);
      reasons.push(`${families.length} independent sources agree, area not confirmed`);
    } else {
      score = Math.min(0.8, best);
      if (boundary.pincode.status === "consistent" && best >= 0.7) {
        score = Math.min(0.8, score + 0.05);
        reasons.push("pincode area consistent");
      }
      reasons.push(`single source family (${families[0]})`);
    }
    if (boundary.pincode.status === "inconsistent") {
      score = Math.min(score, 0.5);
      reasons.push(`pincode contradicted: nearest feature with this pincode is ${boundary.pincode.nearestSameM} m away`);
    }
    if (boundary.insideLocal === false) {
      score = Math.min(score, 0.45);
      reasons.push(`outside the registered ${boundary.localKind === "compact_district" ? "district" : "taluka"}`);
    }
    out.push({ lat: primary.lat, lng: primary.lng, score: round2(score), primary, members, families, boundary, clusters: 0, reasons });
  }
  for (const v of out) {
    v.clusters = out.length;
    if (out.length > 1) {
      v.score = Math.min(v.score, 0.65);
      v.reasons.push(`${out.length} disagreeing locations: left for review`);
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

/* ---------------------------------------------------------------------------------------------- */
/* Name-match guards (applied to OSM / Wikidata name matches before verification)                   */
/* ---------------------------------------------------------------------------------------------- */

/** Highest score a single-word ("weak") key can reach, and only with a direct addr:postcode match on the feature. */
export const WEAK_KEY_MAX = 0.7;

/**
 * Locality guard + weak-key rule for a name match:
 *  - the project's key or the feature's key is the name of an OSM place (suburb, village, town…): the "match" is a
 *    locality, e.g. "Plot No 1 Sector 31 Taloja" → key TALOJA. Marked centroid-only: never a pin.
 *  - weak key (one distinctive word): without a direct postcode tag match → ≤ 0.65; with one → ≤ 0.70.
 */
export function guardNameMatch(
  m: { score: number; projectKey: string; featureKey: string; weakName: boolean; postcodeMatch: boolean | null },
  placeKeys: Set<string>,
): { score: number; centroidOnly: boolean; reason: string | null } {
  if (placeKeys.has(m.projectKey) || placeKeys.has(m.featureKey)) {
    return { score: Math.min(m.score, 0.3), centroidOnly: true, reason: `name is a locality (${placeKeys.has(m.projectKey) ? m.projectKey : m.featureKey})` };
  }
  if (m.weakName) {
    if (m.postcodeMatch !== true) return { score: Math.min(m.score, 0.65), centroidOnly: false, reason: "single-word name without a postcode tag on the feature" };
    return { score: Math.min(m.score, WEAK_KEY_MAX), centroidOnly: false, reason: "single-word name: capped" };
  }
  return { score: m.score, centroidOnly: false, reason: null };
}
