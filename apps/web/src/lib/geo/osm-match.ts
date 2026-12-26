/**
 * Pure name-matching between registry projects and named map features (OpenStreetMap buildings/estates,
 * Wikidata buildings). Produces candidate locations with a score; it never publishes anything itself.
 * Scoring is documented in docs/PINS.md.
 */

export type OsmFeature = {
  osmType: "node" | "way" | "relation";
  osmId: number;
  name: string;
  lat: number;
  lng: number;
  kind: "building" | "landuse" | "other";
  postcode: string | null;
  /** Other names for the same feature (OSM alt_name/official_name, Wikidata aliases). */
  altNames?: string[];
  /** Developer/owner names attached to the feature (OSM operator/owner/brand/developer/builder, Wikidata P178/P127). */
  developerNames?: string[];
  /** Canonical URL of the feature when it is not an OSM element (e.g. a Wikidata item). */
  ref?: string;
};

export type ProjectForMatch = {
  projectId: number;
  name: string;
  pincode: string | null;
  districtPolygon: GeoJsonPolygonish | null;
  /** Taluka boundary when one exists (21 of 25 talukas); outside it is strong negative evidence. */
  talukaPolygon?: GeoJsonPolygonish | null;
  /**
   * What `talukaPolygon` is: the taluka itself, or a compact district (< 600 km², Mumbai City / Suburban, where
   * OSM has no taluka relations) standing in for it. Reported in evidence.
   */
  localAreaKind?: "taluka" | "compact_district";
  /** Registered promoter (legal name). */
  developerName?: string | null;
  /** How many distinct pincodes registry projects with the same name key are spread over (1 = only this one). */
  registryPincodesForKey?: number;
};

export type GeoJsonPolygonish = { type: "Polygon" | "MultiPolygon"; coordinates: number[][][] | number[][][][] };

export type MatchEvidence = {
  osmName: string;
  osmKind: string;
  nameKey: string;
  /** Number of distinct sites (clusters) sharing the name key; > 1 = ambiguous (shown by Location review). */
  candidatesForKey: number;
  /** Features merged into this site (towers of one complex). */
  featuresInSite: number;
  exactBuildingName: boolean;
  postcodeMatch: boolean | null;
  nearbyPostcode: { match: boolean | null; samples: number };
  insideDistrict: boolean | null;
  insideTaluka: boolean | null;
  developerMatch: boolean | null;
  /** The feature's developer tag names the brand that is also in the project name (e.g. "Piramal Realty" ↔ "Piramal Revanta"). */
  brandMatch: boolean;
  localAreaKind: "taluka" | "compact_district" | null;
  developerTags: string[];
  weakName: boolean;
  registryPincodesForKey: number;
  matcher: string;
};

export type Candidate = { projectId: number; lat: number; lng: number; score: number; sourceRef: string; evidence: MatchEvidence };

export const MATCHER_VERSION = "pins-v3";
/** Highest score an uncorroborated or ambiguous match can get: below the 0.70 publish gate. */
export const CAP_UNSURE = 0.65;

/* ---------------------------------------------------------------------------------------------- */
/* Names                                                                                           */
/* ---------------------------------------------------------------------------------------------- */

// Legal / society noise: never identifies a project.
const LEGAL = new Set([
  "CHS", "CHSL", "LTD", "PVT", "THE", "AND", "PROJECT", "CO", "OP", "COOP", "OPERATIVE", "HSG", "HOUSING", "SOC", "SOCIETY",
  "LIMITED", "PRIVATE", "PREMISES", "SRA", "REDEVELOPMENT", "PROPOSED", "OF", "AT", "ON",
]);
// Words that introduce a sub-building / phase identifier ("Tower A", "Phase 2", "Wing B", "Part-1", "Sector VIII").
const QUALIFIER = new Set([
  "PHASE", "PH", "WING", "WINGS", "TOWER", "TOWERS", "BUILDING", "BUILDINGS", "BLDG", "BLDGS", "BLOCK", "BLOCKS", "PART", "SECTOR",
  "PLOT", "CLUSTER", "STAGE", "NO", "NOS", "TYPE", "UNIT", "LAYOUT", "EXTENSION", "EXT",
]);
const ROMAN = /^(?=[IVX]+$)X{0,2}(IX|IV|V?I{0,3})$/;
const isIdentifier = (w: string) =>
  /^\d+$/.test(w) || ROMAN.test(w) || /^[A-Z]$/.test(w) || /^[A-Z]{1,2}\d{1,2}$/.test(w) || /^\d{1,3}[A-Z]{1,2}$/.test(w);

// Names too generic to identify one place even when unique in the source: a key made only of these is dropped.
const GENERIC = new Set([
  "RESIDENCY", "RESIDENCE", "RESIDENCES", "HEIGHTS", "APARTMENT", "APARTMENTS", "APT", "COMPLEX", "ENCLAVE", "PARK", "PLAZA", "NAGAR",
  "SAI", "SHREE", "SHRI", "SRI", "OM", "DARSHAN", "KRUPA", "KRIPA", "SADAN", "BHAVAN", "BHUVAN", "NIWAS", "NIVAS", "DHAM", "VILLA", "VILLAS",
  "VIHAR", "GARDEN", "GARDENS", "CORNER", "ARCADE", "PALACE", "PRIDE", "HOMES", "HOME", "CITY", "AVENUE", "SQUARE", "VIEW", "HILL", "HILLS",
  "VALLEY", "CASTLE", "MANOR", "PARADISE", "PALMS", "GREENS", "GREEN", "GANESH", "GANESHA", "LAXMI", "LAKSHMI", "KRISHNA", "RAM", "SHIV",
  "SHIVAM", "JAI", "JAY", "MATA", "BALAJI", "DATTA", "GURU", "SAIBABA", "SIDDHI", "VINAYAK", "SIDDHIVINAYAK", "MAULI", "MAHAL", "MANZIL",
  "SHANTI", "ANAND", "NEW", "ROYAL", "GOLDEN", "SILVER", "PEARL", "STAR", "SUN", "MOON", "SKY", "DREAM", "DREAMS", "BLUE", "WHITE",
  "COLONY", "CHAWL", "HOUSE", "ESTATE", "CENTRE", "CENTER", "POINT", "PLACE", "COURT", "HALL", "MANSION", "TOWNSHIP", "DEEP", "KUNJ",
  "SMRUTI", "SMRITI", "ASHIRWAD", "ASHIRVAD", "KUTIR", "SANKUL", "PRAKASH", "JYOTI", "GANGA", "YAMUNA", "LAKE", "RIVER", "SEA", "OCEAN",
  "GALAXY", "SUNSHINE", "SUNRISE", "SUNSET", "PLATINUM", "DIAMOND", "EMERALD", "CRYSTAL", "IMPERIAL", "ELITE", "PRIME", "GRAND", "MAJESTIC",
  "SIGNATURE", "SPLENDOUR", "SPLENDOR", "SAPPHIRE", "ORCHID", "LOTUS", "ROSE", "TULIP", "LILY", "JASMINE", "MAHAVIR", "PARSHWA", "NAVKAR",
  "ONE", "VASTU", "SHANTINATH", "GOKUL", "GOKULDHAM", "VRINDAVAN", "VRUNDAVAN", "TRIMURTI", "SAMARTH", "SWAMI", "AMBE", "DURGA", "SHUBH",
  "LABH", "SHREEJI", "SHRIJI", "BHAGWATI", "TIRUPATI", "PADMAVATI", "AASHIRWAD", "SHIVSHAKTI", "JAGRUTI", "SAGAR",
]);

/** Uppercase, ASCII words; "&" → AND; parenthetical remarks removed. */
function words(name: string): string[] {
  return name
    .toUpperCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Base name key: drops legal noise, sub-building qualifiers with their identifiers ("Tower A", "Phase 2",
 * "Wing B", "Part-1", "Bldg No. 3") and stray identifiers. "Lodha Amara Tower 3 - Phase II" → "LODHA AMARA".
 */
export function nameKey(name: string): string {
  const ws = words(name).filter((w) => !LEGAL.has(w));
  const out: string[] = [];
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i];
    if (QUALIFIER.has(w)) {
      // Swallow the identifier(s) that follow: "WING A AND B", "TOWER 1 2".
      while (i + 1 < ws.length && (isIdentifier(ws[i + 1]) || ws[i + 1] === "AND" || QUALIFIER.has(ws[i + 1]))) i++;
      continue;
    }
    if (isIdentifier(w)) continue;
    out.push(w);
  }
  return out.join(" ");
}

/** Full key: legal noise removed but sub-building qualifiers kept ("LODHA STERLING TOWER C"). */
export function fullKey(name: string): string {
  return words(name)
    .filter((w) => !LEGAL.has(w))
    .join(" ");
}

export function isSpecificEnough(key: string): boolean {
  const ws = key.split(" ").filter(Boolean);
  if (key.replace(/ /g, "").length < 6) return false;
  if (ws.every((w) => GENERIC.has(w))) return false;
  return true;
}

/** One distinctive word, or a very short key: plausible coincidence across MMR. */
export function isWeakKey(key: string): boolean {
  const distinctive = key.split(" ").filter((w) => w && !GENERIC.has(w));
  return distinctive.length < 2 && key.replace(/ /g, "").length < 12;
}

/* ---------------------------------------------------------------------------------------------- */
/* Developer names                                                                                 */
/* ---------------------------------------------------------------------------------------------- */

const DEV_NOISE = new Set([
  ...LEGAL, "MS", "M", "S", "LLP", "INDIA", "GROUP", "DEVELOPERS", "DEVELOPER", "DEVELOPMENT", "DEVELOPMENTS", "BUILDERS", "BUILDER",
  "REALTY", "REALTORS", "REALTOR", "REAL", "ESTATES", "INFRA", "INFRASTRUCTURE", "INFRASTRUCTURES", "INFRATECH", "INFRAPROJECTS", "PROJECTS",
  "CONSTRUCTION", "CONSTRUCTIONS", "PROPERTIES", "PROPERTY", "ENTERPRISES", "ENTERPRISE", "CORPORATION", "CORP", "ASSOCIATES", "PROMOTERS",
  "HOMES", "HOUSING", "LANDMARK", "LANDMARKS", "LIFESPACES", "LIFESPACE", "SPACES", "VENTURES", "HOLDINGS", "INVESTMENTS", "COMPANY",
  "PARTNERS", "TRUST", "NIRMAN", "SHREE", "SHRI", "SAI", "OM", "NEW", "AND", "THE",
]);

/** Distinctive tokens of a developer name: "M/s. Lodha Developers Ltd" → ["LODHA"]. */
export function developerTokens(name: string | null | undefined): string[] {
  if (!name) return [];
  return [...new Set(words(name).filter((w) => w.length >= 3 && !DEV_NOISE.has(w) && !/^\d+$/.test(w)))];
}

/** true = a distinctive developer token appears in the feature's developer tags; false = tags present, none overlap; null = no data. */
export function developerMatches(projectDeveloper: string | null | undefined, featureDevelopers: string[] | undefined): boolean | null {
  const p = developerTokens(projectDeveloper);
  const f = new Set((featureDevelopers ?? []).flatMap((d) => developerTokens(d)));
  if (!p.length || !f.size) return null;
  return p.some((t) => f.has(t));
}

/* ---------------------------------------------------------------------------------------------- */
/* Geometry                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

/** Ray-casting point-in-polygon for (Multi)Polygon GeoJSON; lon/lat order. */
export function pointInPolygon(lng: number, lat: number, geom: GeoJsonPolygonish): boolean {
  const polys = (geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates) as number[][][][];
  for (const poly of polys) {
    let inside = false;
    for (const ring of poly) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i];
        const [xj, yj] = ring[j];
        if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
      }
    }
    if (inside) return true;
  }
  return false;
}

export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(bLat - aLat);
  const dLng = toRad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(aLat)) * Math.cos(toRad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Single-linkage clustering: features within `radiusM` of any member join the same site. */
export function clusterFeatures(feats: OsmFeature[], radiusM = 500): OsmFeature[][] {
  const clusters: OsmFeature[][] = [];
  for (const f of feats) {
    const hits = clusters.filter((c) => c.some((g) => distanceM(f.lat, f.lng, g.lat, g.lng) <= radiusM));
    if (!hits.length) clusters.push([f]);
    else {
      const merged = hits.flat();
      merged.push(f);
      for (const h of hits) clusters.splice(clusters.indexOf(h), 1);
      clusters.push(merged);
    }
  }
  return clusters;
}

/**
 * Postcodes carried by nearby mapped features (addr:postcode). Used only as corroborating evidence for a
 * named match ("the buildings around this one are in 400607"), never as a pin.
 */
export class PostcodeGrid {
  private readonly cells = new Map<string, Array<{ lat: number; lng: number; postcode: string }>>();
  private static readonly CELL = 0.01; // ~1.1 km
  constructor(features: Array<{ lat: number; lng: number; postcode: string | null }>) {
    for (const f of features) {
      const pc = f.postcode?.replace(/\s/g, "");
      if (!pc || !/^\d{6}$/.test(pc)) continue;
      const k = this.key(f.lat, f.lng);
      const list = this.cells.get(k);
      const item = { lat: f.lat, lng: f.lng, postcode: pc };
      if (list) list.push(item);
      else this.cells.set(k, [item]);
    }
  }
  private key(lat: number, lng: number) {
    return `${Math.floor(lat / PostcodeGrid.CELL)}:${Math.floor(lng / PostcodeGrid.CELL)}`;
  }
  /** Postcodes of features within radiusM (radius ≤ ~1 km). */
  near(lat: number, lng: number, radiusM = 750): string[] {
    const cy = Math.floor(lat / PostcodeGrid.CELL);
    const cx = Math.floor(lng / PostcodeGrid.CELL);
    const out: string[] = [];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        for (const p of this.cells.get(`${cy + dy}:${cx + dx}`) ?? []) if (distanceM(lat, lng, p.lat, p.lng) <= radiusM) out.push(p.postcode);
    return out;
  }
  /** match=true when ≥ 2 nearby features carry postcodes and most equal `pincode`; false when ≥ 2 and none do. */
  consensus(lat: number, lng: number, pincode: string | null, radiusM = 750): { match: boolean | null; samples: number } {
    if (!pincode) return { match: null, samples: 0 };
    const pcs = this.near(lat, lng, radiusM);
    if (pcs.length < 2) return { match: null, samples: pcs.length };
    const same = pcs.filter((p) => p === pincode).length;
    if (same * 2 > pcs.length) return { match: true, samples: pcs.length };
    if (same === 0) return { match: false, samples: pcs.length };
    return { match: null, samples: pcs.length };
  }
}

/* ---------------------------------------------------------------------------------------------- */
/* OSM tags                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

// building=* values that can be (part of) a registered real-estate project.
const PROJECT_BUILDINGS = new Set([
  "yes", "residential", "apartments", "house", "detached", "semidetached_house", "terrace", "commercial", "office", "retail",
  "construction", "tower", "mixed", "mixed_use", "dormitory", "bungalow", "villa", "flats",
]);
const NON_PROJECT_TAGS: Array<[string, RegExp]> = [
  ["amenity", /^(place_of_worship|school|college|university|hospital|clinic|police|fire_station|townhall|library|bank|post_office|community_centre|marketplace|bus_station)$/],
  ["tourism", /^(hotel|motel|guest_house|hostel|museum|attraction)$/],
  ["historic", /./],
  ["railway", /./],
  ["aeroway", /./],
  ["religion", /./],
  ["shop", /^(mall|supermarket|department_store)$/],
];

/** building / landuse=residential estate / other (not usable as a project pin). */
export function classifyOsmTags(tags: Record<string, string> | undefined): OsmFeature["kind"] {
  if (!tags) return "other";
  for (const [k, re] of NON_PROJECT_TAGS) if (tags[k] && re.test(tags[k])) return "other";
  if (tags.building) return PROJECT_BUILDINGS.has(tags.building) ? "building" : "other";
  if (tags.landuse === "residential") return "landuse";
  return "other";
}

export function osmDeveloperTags(tags: Record<string, string> | undefined): string[] {
  if (!tags) return [];
  return ["operator", "owner", "brand", "developer", "builder"].map((k) => tags[k]).filter((v): v is string => !!v && v.trim().length > 0);
}

export function osmAltNames(tags: Record<string, string> | undefined): string[] {
  if (!tags) return [];
  return ["alt_name", "official_name", "name:en", "short_name"]
    .flatMap((k) => (tags[k] ? tags[k].split(";") : []))
    .map((s) => s.trim())
    .filter(Boolean);
}

/* ---------------------------------------------------------------------------------------------- */
/* Matching                                                                                        */
/* ---------------------------------------------------------------------------------------------- */

/** Score bands used in reports and the review UI: high ≥ 0.85, medium 0.70–0.84, low < 0.70. */
export function scoreBand(score: number): "high" | "medium" | "low" {
  return score >= 0.85 ? "high" : score >= 0.7 ? "medium" : "low";
}

/** Index by base name key over the main name and alternative names; a feature appears once per key. */
export function indexFeatures(features: OsmFeature[]): Map<string, OsmFeature[]> {
  const idx = new Map<string, OsmFeature[]>();
  for (const f of features) {
    if (f.kind === "other") continue;
    const keys = new Set([f.name, ...(f.altNames ?? [])].map(nameKey).filter(Boolean));
    for (const k of keys) {
      const list = idx.get(k);
      if (list) list.push(f);
      else idx.set(k, [f]);
    }
  }
  return idx;
}

export type MatchOptions = {
  postcodes?: PostcodeGrid;
  /** Cluster radius for towers of one complex. */
  siteRadiusM?: number;
  /** Maximum number of distinct sites for a key before it is treated as ambiguous and dropped. */
  maxSites?: number;
};

function featureRef(f: OsmFeature): string {
  return f.ref ?? `https://www.openstreetmap.org/${f.osmType}/${f.osmId}`;
}

/**
 * Scoring (docs/PINS.md). Candidates ≥ 0.70 that are a project's only pending candidate can be applied
 * without manual review (locations:auto-approve), so 0.70 is the effective publish gate:
 *  base 0.50   exact normalised base-name match on a building / residential estate
 *  +0.10       the name key resolves to exactly one site (towers within 500 m are one site)
 *  +0.05       the project's full name incl. tower/wing matches a feature in the site exactly
 *  +0.25/−0.30 feature addr:postcode equals / differs from the registry pincode
 *  +0.15/−0.20 (only without a direct postcode) nearby features' postcodes agree / all disagree
 *  +0.10/−0.25 inside / outside the project's taluka boundary (or its compact district when the taluka has none)
 *  +0.15/−0.05 feature developer/operator/owner/brand tag matches / differs from the registered promoter
 *  +0.10       (instead of −0.05) that tag names the brand in the project name (promoter is an SPV of the brand)
 *  −0.10       weak key (one distinctive word)
 *  −0.15       the same name key is registered in ≥ 2 pincodes and no postcode evidence picks this one
 *  capped at 0.65 (below the gate): no corroboration (taluka/compact district, postcode, developer/brand); > 1 site for the key;
 *              weak key without postcode evidence; key registered in ≥ 2 pincodes without postcode or developer evidence
 *  dropped:    outside the project's district; > 3 sites for the key; generic or too-short names
 * Unique + inside taluka = 0.70; bulk-approval level 0.85 needs postcode or developer evidence on top.
 */
export function matchProject(p: ProjectForMatch, idx: Map<string, OsmFeature[]>, opt: MatchOptions = {}): Candidate[] {
  const key = nameKey(p.name);
  if (!key || !isSpecificEnough(key)) return [];
  const feats = idx.get(key) ?? [];
  if (feats.length === 0) return [];
  const sites = clusterFeatures(feats, opt.siteRadiusM ?? 500);
  if (sites.length > (opt.maxSites ?? 3)) return [];
  const projectFull = fullKey(p.name);
  const weak = isWeakKey(key);
  const peers = p.registryPincodesForKey ?? 1;
  const out: Candidate[] = [];
  for (const site of sites) {
    const exact = site.find((f) => [f.name, ...(f.altNames ?? [])].some((n) => fullKey(n) === projectFull));
    const estate = site.find((f) => f.kind === "landuse");
    let rep = exact ?? estate;
    if (!rep) {
      const cLat = site.reduce((s, f) => s + f.lat, 0) / site.length;
      const cLng = site.reduce((s, f) => s + f.lng, 0) / site.length;
      rep = site.reduce((a, b) => (distanceM(cLat, cLng, a.lat, a.lng) <= distanceM(cLat, cLng, b.lat, b.lng) ? a : b));
    }
    const inside = p.districtPolygon ? pointInPolygon(rep.lng, rep.lat, p.districtPolygon) : null;
    if (inside === false) continue;
    const insideTaluka = p.talukaPolygon ? pointInPolygon(rep.lng, rep.lat, p.talukaPolygon) : null;
    const pcs = site.map((f) => f.postcode?.replace(/\s/g, "")).filter((x): x is string => !!x);
    const postcodeMatch = pcs.length && p.pincode ? pcs.includes(p.pincode) : null;
    const nearby = postcodeMatch === null && opt.postcodes ? opt.postcodes.consensus(rep.lat, rep.lng, p.pincode) : { match: null, samples: 0 };
    const devTags = [...new Set(site.flatMap((f) => f.developerNames ?? []))];
    const developerMatch = developerMatches(p.developerName, devTags);
    const brandMatch = developerMatch !== true && developerMatches(p.name, devTags) === true;

    const postcodeEvidence = postcodeMatch === true || nearby.match === true;
    const corroborated = postcodeEvidence || insideTaluka === true || developerMatch === true || brandMatch;
    let score = 0.5;
    if (sites.length === 1) score += 0.1;
    if (exact && projectFull !== key) score += 0.05;
    if (postcodeMatch === true) score += 0.25;
    if (postcodeMatch === false) score -= 0.3;
    if (nearby.match === true) score += 0.15;
    if (nearby.match === false) score -= 0.2;
    if (insideTaluka === true) score += 0.1;
    if (insideTaluka === false) score -= 0.25;
    if (developerMatch === true) score += 0.15;
    if (brandMatch) score += 0.1;
    else if (developerMatch === false) score -= 0.05;
    if (weak) score -= 0.1;
    if (peers >= 2 && !postcodeEvidence) score -= 0.15;
    // Publish-gate caps (candidates ≥ 0.70 may be applied without review): uncertain matches stay ≤ 0.65.
    if (!corroborated) score = Math.min(score, CAP_UNSURE);
    if (sites.length > 1) score = Math.min(score, CAP_UNSURE);
    if (weak && !postcodeEvidence) score = Math.min(score, CAP_UNSURE);
    if (peers >= 2 && !postcodeEvidence && developerMatch !== true) score = Math.min(score, CAP_UNSURE);
    score = Math.max(0, Math.min(1, Math.round(score * 100) / 100));
    out.push({
      projectId: p.projectId,
      lat: Math.round(rep.lat * 1e6) / 1e6,
      lng: Math.round(rep.lng * 1e6) / 1e6,
      score,
      sourceRef: featureRef(rep),
      evidence: {
        osmName: rep.name,
        osmKind: rep.kind,
        nameKey: key,
        candidatesForKey: sites.length,
        featuresInSite: site.length,
        exactBuildingName: !!exact,
        postcodeMatch,
        nearbyPostcode: nearby,
        insideDistrict: inside,
        insideTaluka,
        developerMatch,
        brandMatch,
        localAreaKind: p.talukaPolygon ? (p.localAreaKind ?? "taluka") : null,
        developerTags: devTags.slice(0, 5),
        weakName: weak,
        registryPincodesForKey: peers,
        matcher: MATCHER_VERSION,
      },
    });
  }
  return out;
}

/** Approximate area of a (Multi)Polygon in km² (outer rings minus holes, equirectangular; fine at MMR scale). */
export function polygonAreaKm2(geom: GeoJsonPolygonish): number {
  const polys = (geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates) as number[][][][];
  let total = 0;
  for (const poly of polys) {
    poly.forEach((ring, i) => {
      if (!ring.length) return;
      const lat0 = (ring.reduce((a, c) => a + c[1], 0) / ring.length) * (Math.PI / 180);
      const kx = 111.32 * Math.cos(lat0);
      const ky = 110.57;
      let a = 0;
      for (let j = 0, k = ring.length - 1; j < ring.length; k = j++) a += ring[k][0] * kx * (ring[j][1] * ky) - ring[j][0] * kx * (ring[k][1] * ky);
      total += (i === 0 ? 1 : -1) * Math.abs(a / 2);
    });
  }
  return total;
}
