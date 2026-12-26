/**
 * Address → coordinate candidates via Nominatim (OpenStreetMap, ODbL). Usage policy:
 * https://operations.osmfoundation.org/policies/nominatim/ — at most 1 request/second, a real User-Agent,
 * results cached (on disk, so re-runs do not repeat requests), no bulk/systematic geocoding at scale.
 *
 * The pure part (`scoreResults`) accepts a result only when:
 *  - it lies inside the project's district boundary (geo_boundaries, district level) and the MMR envelope;
 *  - it is at least street level. Locality / suburb / city / postcode-only results are dropped.
 * Scores are capped at 0.80 so geocoder candidates never qualify for Location review's bulk approval (≥ 0.85):
 * an editor looks at each one.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pointInPolygon, type GeoJsonPolygonish } from "../geo/osm-match";
import { USER_AGENT } from "./fetcher";

export type NominatimResult = {
  place_id?: number;
  osm_type?: string; // node | way | relation
  osm_id?: number;
  lat: string;
  lon: string;
  display_name: string;
  category?: string; // jsonv2
  class?: string; // json
  type: string;
  addresstype?: string;
  place_rank?: number;
  importance?: number;
  address?: Record<string, string>;
};

export type GeocodeTier = "building" | "estate" | "street";

export type GeocodeCandidate = {
  lat: number;
  lng: number;
  score: number;
  tier: GeocodeTier;
  sourceRef: string; // https://www.openstreetmap.org/<type>/<id>
  evidence: {
    osmName: string; // shown by the existing Location review UI
    query: string;
    nominatimClass: string;
    nominatimType: string;
    addresstype: string | null;
    placeRank: number | null;
    postcodeMatch: boolean | null;
    candidatesForKey: number; // results returned for the query (shown by Location review)
    insideDistrict: true;
    method: "nominatim";
  };
};

const MMR = { lat: [18.0, 20.5], lng: [72.0, 74.0] } as const;
const MAX_SCORE = 0.8;

const LOCALITY_TYPES = new Set([
  "suburb", "neighbourhood", "quarter", "city_block", "locality", "village", "hamlet", "town", "city", "municipality", "county",
  "state_district", "state", "district", "region", "country", "postcode", "island", "isolated_dwelling", "borough", "administrative", "city_district",
]);
const STREET_TYPES = new Set(["road", "street", "residential", "primary", "secondary", "tertiary", "trunk", "unclassified", "service", "living_street", "pedestrian"]);

/** building/house > named estate or premises > street. null = too coarse (locality and above) or not a place. */
export function classifyResult(r: NominatimResult): GeocodeTier | null {
  const cls = (r.category ?? r.class ?? "").toLowerCase();
  const type = (r.type ?? "").toLowerCase();
  const at = (r.addresstype ?? "").toLowerCase();
  const rank = r.place_rank ?? null;
  if (cls === "boundary" || (cls === "place" && LOCALITY_TYPES.has(type))) return null;
  if (LOCALITY_TYPES.has(at)) return null;
  if (rank != null && rank < 26) return null;
  if (cls === "building" || at === "building" || type === "house" || at === "house" || (cls === "place" && type === "house")) return "building";
  if (cls === "highway" || at === "road" || (STREET_TYPES.has(type) && cls === "highway")) return "street";
  if (cls === "landuse" && type === "residential") return "estate";
  if (rank != null && rank >= 28) return "estate"; // named premises / amenity on a single site
  return null;
}

const TIER_BASE: Record<GeocodeTier, number> = { building: 0.75, estate: 0.65, street: 0.5 };

export function buildGeocodeQuery(address: string, pincode: string | null): string {
  let q = address.replace(/\s+/g, " ").trim().replace(/[,\s]+$/, "");
  if (pincode && !q.includes(pincode)) q += `, ${pincode}`;
  if (!/maharashtra/i.test(q)) q += ", Maharashtra";
  if (!/\bindia\b/i.test(q)) q += ", India";
  return q;
}

export function scoreResults(
  results: NominatimResult[],
  ctx: { query: string; pincode: string | null; districtPolygon: GeoJsonPolygonish | null },
): GeocodeCandidate[] {
  if (!ctx.districtPolygon) return []; // no boundary → cannot verify the district → nothing accepted
  const out: GeocodeCandidate[] = [];
  for (const r of results) {
    const lat = Number(r.lat);
    const lng = Number(r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (lat < MMR.lat[0] || lat > MMR.lat[1] || lng < MMR.lng[0] || lng > MMR.lng[1]) continue;
    const tier = classifyResult(r);
    if (!tier) continue;
    if (!pointInPolygon(lng, lat, ctx.districtPolygon)) continue;
    if (!r.osm_type || r.osm_id == null) continue;
    const pc = r.address?.postcode?.replace(/\s/g, "") ?? null;
    const postcodeMatch = pc && ctx.pincode ? pc === ctx.pincode : null;
    let score = TIER_BASE[tier];
    if (postcodeMatch === true) score += 0.05;
    if (postcodeMatch === false) score -= 0.2;
    if (results.length > 1) score -= 0.05; // several hits: less certain
    score = Math.max(0, Math.min(MAX_SCORE, Math.round(score * 100) / 100));
    if (score < 0.3) continue;
    const osmType = r.osm_type.toLowerCase().replace(/^n$/, "node").replace(/^w$/, "way").replace(/^r$/, "relation");
    out.push({
      lat: Math.round(lat * 1e6) / 1e6,
      lng: Math.round(lng * 1e6) / 1e6,
      score,
      tier,
      sourceRef: `https://www.openstreetmap.org/${osmType}/${r.osm_id}`,
      evidence: {
        osmName: r.display_name,
        query: ctx.query,
        nominatimClass: r.category ?? r.class ?? "",
        nominatimType: r.type,
        addresstype: r.addresstype ?? null,
        placeRank: r.place_rank ?? null,
        postcodeMatch,
        candidatesForKey: results.length,
        insideDistrict: true,
        method: "nominatim",
      },
    });
  }
  const seen = new Set<string>();
  return out
    .sort((a, b) => b.score - a.score)
    .filter((c) => (seen.has(c.sourceRef) ? false : (seen.add(c.sourceRef), true)))
    .slice(0, 3);
}

/* ---------------------------------------------------------------------------------------------- */
/* Rate-limited, cached client                                                                     */
/* ---------------------------------------------------------------------------------------------- */

export const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";
export const NOMINATIM_MIN_INTERVAL_MS = 1100;
export const GEOCODE_CACHE_DIR = path.resolve(process.cwd(), "..", "..", "data", "raw", "nominatim-geocode");

export class NominatimClient {
  private last = 0;
  requests = 0;
  cacheHits = 0;
  constructor(
    private cacheDir = GEOCODE_CACHE_DIR,
    private deps: { fetchImpl?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number } = {},
  ) {}

  cacheFile(query: string): string {
    return path.join(this.cacheDir, `${createHash("sha256").update(query.toLowerCase()).digest("hex").slice(0, 32)}.json`);
  }

  searchUrl(query: string): string {
    const u = new URL(NOMINATIM_URL);
    u.search = new URLSearchParams({ q: query, format: "jsonv2", addressdetails: "1", limit: "5", countrycodes: "in" }).toString();
    return u.toString();
  }

  async search(query: string, opts: { refetch?: boolean } = {}): Promise<NominatimResult[]> {
    const file = this.cacheFile(query);
    if (!opts.refetch && existsSync(file)) {
      this.cacheHits++;
      return (JSON.parse(readFileSync(file, "utf8")) as { results: NominatimResult[] }).results;
    }
    const now = this.deps.now ?? Date.now;
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const wait = this.last + NOMINATIM_MIN_INTERVAL_MS - now();
    if (wait > 0) await sleep(wait);
    this.last = now();
    this.requests++;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    try {
      const res = await (this.deps.fetchImpl ?? fetch)(this.searchUrl(query), {
        headers: { "User-Agent": USER_AGENT, "Accept-Language": "en", Accept: "application/json" },
        signal: ctrl.signal,
      });
      if (res.status === 429 || res.status === 403) throw new Error(`Nominatim refused the request (${res.status}); stop and retry later`);
      if (!res.ok) throw new Error(`Nominatim ${res.status}`);
      const results = (await res.json()) as NominatimResult[];
      mkdirSync(this.cacheDir, { recursive: true });
      writeFileSync(file, JSON.stringify({ query, url: this.searchUrl(query), retrievedAt: new Date().toISOString(), results }));
      return results;
    } finally {
      clearTimeout(timer);
    }
  }
}
