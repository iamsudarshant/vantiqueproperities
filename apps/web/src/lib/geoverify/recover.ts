/**
 * Recovers a project's position from what the promoter filed with MahaRERA. Pure: no I/O (scripts/locations-recover.ts).
 *  - readings(): a geotag typed as degrees-minutes-seconds with the dots in the wrong place ("19.051026" for 19°05'10.26")
 *  - Land: is a point in the sea? (OSM coastline)
 *  - AddressIndex: neighbouring buildings, streets and localities named in the address, looked up near the project's PIN code
 */
import { distanceM } from "../geo/osm-match";

export type Pt = { lat: number; lng: number };
export const BOX = { lat: [18.4, 20.5], lng: [72.6, 73.95] } as const;
export const inBox = (p: Pt) => p.lat >= BOX.lat[0] && p.lat <= BOX.lat[1] && p.lng >= BOX.lng[0] && p.lng <= BOX.lng[1];

/** "19.051026" read as 19° 05' 10.26" ("dms") or 19° 05.1026' ("dm"). Null when minutes or seconds would be 60 or more. */
export function asMinutes(raw: string, how: "dms" | "dm"): number | null {
  const m = raw.trim().match(/^(\d{2})\.(\d+)$/);
  if (!m) return null;
  const f = m[2].replace(/0+$/, "").padEnd(6, "0");
  const min = Number(f.slice(0, 2));
  if (min >= 60) return null;
  if (how === "dm") return Number(m[1]) + Number(`${f.slice(0, 2)}.${f.slice(2)}`) / 60;
  const sec = Number(`${f.slice(2, 4)}.${f.slice(4)}`);
  return sec >= 60 ? null : Number(m[1]) + min / 60 + sec / 3600;
}

export type Reading = Pt & { how: "as filed" | "swapped" | "dms" | "dm" };
/** Every way to read the filed pair that lands inside the region, the filed one first. */
export function readings(latRaw: unknown, lngRaw: unknown): Reading[] {
  const a = String(latRaw ?? "").trim(), b = String(lngRaw ?? "").trim();
  if (!Number(a) || !Number(b)) return [];
  const out: Reading[] = [];
  const add = (lat: number | null, lng: number | null, how: Reading["how"]) => {
    if (lat != null && lng != null && inBox({ lat, lng })) out.push({ lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, how });
  };
  for (const [x, y, sw] of [[a, b, false], [b, a, true]] as const) {
    add(Number(x), Number(y), sw ? "swapped" : "as filed");
    add(asMinutes(x, "dms"), asMinutes(y, "dms"), "dms");
    add(asMinutes(x, "dm"), asMinutes(y, "dm"), "dm");
  }
  return out;
}

/** Decimals that carry information ("19.000000000" → 0, "19.05" → 2). */
export const usefulDecimals = (raw: unknown) => (String(raw ?? "").split(".")[1] ?? "").replace(/0+$/, "").slice(0, 8).length;

/** OSM draws coastlines with the land on the left. */
export class Land {
  private segs: [number, number, number, number][] = [];
  constructor(coast: [number, number][][]) {
    for (const l of coast) for (let i = 1; i < l.length; i++) this.segs.push([l[i - 1][0], l[i - 1][1], l[i][0], l[i][1]]);
  }
  /** Metres into the sea (0 = on land). */
  seaM(p: Pt): number {
    const kx = 111_320 * Math.cos((p.lat * Math.PI) / 180), ky = 110_600;
    let best = Infinity, side = 1;
    for (const [aLat, aLng, bLat, bLng] of this.segs) {
      const ax = (aLng - p.lng) * kx, ay = (aLat - p.lat) * ky, dx = (bLng - aLng) * kx, dy = (bLat - aLat) * ky;
      const len = dx * dx + dy * dy || 1e-9;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len));
      const x = ax + t * dx, y = ay + t * dy, d = x * x + y * y;
      const s = dx * -ay - dy * -ax; // cross(direction, start → point): positive = left = land
      // At a shared corner both segments are equally near: trust the one the point is more squarely beside.
      if (d < best - 1e-6 || (Math.abs(d - best) <= 1e-6 && Math.abs(s) / Math.sqrt(len) > Math.abs(side))) { best = d; side = s / Math.sqrt(len); }
    }
    return side < 0 && best < Infinity ? Math.sqrt(best) : 0;
  }
}

const ABBR: Record<string, string> = {
  RD: "ROAD", ROD: "ROAD", MARGH: "MARG", MRG: "MARG", ST: "STREET", LN: "LANE", NGR: "NAGAR", NGAR: "NAGAR", OPP: "", NR: "", NEAR: "", OFF: "", BEHIND: "", OPPOSITE: "", THE: "", DR: "DOCTOR",
  CHS: "", CHSL: "", CHSLTD: "", LTD: "", SOCIETY: "", SOC: "", COOP: "", HOUSING: "", HSG: "", CO: "", OP: "", BLDG: "", BUILDING: "", APT: "APARTMENT", APTS: "APARTMENT", APARTMENTS: "APARTMENT", APPT: "APARTMENT",
  W: "WEST", E: "EAST", COMPLEX: "", CHAWL: "", EXISTING: "", PROPOSED: "", WIDE: "", MTR: "", MT: "", M: "", DP: "", SRI: "SHREE", SHRI: "SHREE", SHREE: "SHREE", GAON: "", VILLAGE: "",
};
export function words(s: string): string[] {
  return s.toUpperCase().replace(/['’.]/g, "").replace(/[^A-Z0-9]+/g, " ").trim().split(" ").map((w) => ABBR[w] ?? w).filter(Boolean);
}
export const key = (s: string) => words(s).join(" ");

const STREET = /\b(ROAD|MARG|LANE|STREET|PATH|HIGHWAY|EXPRESSWAY|GALLI|AVENUE|CHOWK)\b/;
/** Not a name on its own: matches would be arbitrary. */
const GENERIC = new Set(("ROAD MARG LANE STREET MAIN SERVICE INTERNAL HIGHWAY EXPRESSWAY STATION PLOT OPEN LAND NALA NALLAH PUBLIC PRIVATE ADJOINING OTHER PROPERTY SURVEY NO NUMBER CTS CROSS LINK NATIONAL STATE WESTERN EASTERN EXPRESS BYPASS " +
  "GARDEN SCHOOL TEMPLE MANDIR MASJID CHURCH HOSPITAL MARKET GROUND PLAYGROUND PARK HOUSE BUNGALOW SHOP TOILET BUS STOP DEPOT NAGAR COLONY SECTOR PHASE WING EAST WEST NORTH SOUTH MUMBAI THANE NEW OLD APARTMENT TOWER RESIDENCY RAILWAY LINE RIVER CREEK GARAGE OFFICE BANK HOTEL VILLA ESTATE").split(" "));
const specific = (k: string) => k.length >= 5 && k.split(" ").some((w) => w.length >= 4 && !GENERIC.has(w) && !/^\d+$/.test(w));

export type RoadRef = { names: string[]; line: [number, number][] };
export type NamedPoint = { names: string[]; lat: number; lng: number };
export type AddressHit = Pt & { by: "neighbour" | "street" | "locality"; name: string; spreadM: number };
export type AddressParts = { site: (string | null)[]; boundaries: (string | null)[] };

/** Named things around one PIN code. */
export class AddressIndex {
  private pois = new Map<string, Pt[]>();
  private roads = new Map<string, [number, number][]>();
  private places = new Map<string, Pt[]>();
  constructor(private centre: Pt, radiusM: number, ref: { roads: RoadRef[]; pois: NamedPoint[]; places: NamedPoint[] }) {
    const near = (lat: number, lng: number) => Math.abs(lat - centre.lat) < radiusM / 110_000 && Math.abs(lng - centre.lng) < radiusM / 104_000 && distanceM(lat, lng, centre.lat, centre.lng) <= radiusM;
    const put = (m: Map<string, Pt[]>, x: NamedPoint) => { for (const n of x.names) { const k = key(n); if (specific(k)) (m.get(k) ?? m.set(k, []).get(k)!).push({ lat: x.lat, lng: x.lng }); } };
    for (const x of ref.pois) if (near(x.lat, x.lng)) put(this.pois, x);
    for (const x of ref.places) if (near(x.lat, x.lng)) put(this.places, x);
    for (const r of ref.roads) {
      const pts = r.line.filter(([a, b]) => near(a, b));
      if (pts.length) for (const n of r.names) { const k = key(n); if (specific(k)) (this.roads.get(k) ?? this.roads.set(k, []).get(k)!).push(...pts); }
    }
  }
  private static spread(pts: Pt[]): Pt & { spreadM: number } {
    const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const c = { lat: med(pts.map((p) => p.lat)), lng: med(pts.map((p) => p.lng)) };
    return { ...c, spreadM: Math.round(Math.max(...pts.map((p) => distanceM(p.lat, p.lng, c.lat, c.lng)))) };
  }
  /** Phrases of an address part, longest first: "TUREL PAKHADI ROAD, ZAKERIA LANE" → both roads. */
  private static phrases(parts: (string | null)[]): string[] {
    const out = new Set<string>();
    for (const p of parts) for (const seg of (p ?? "").split(/[,;/()&]|\bAND\b|\bBY\b/i)) {
      const w = words(seg);
      for (let n = Math.min(w.length, 6); n >= 1; n--) for (let i = 0; i + n <= w.length; i++) { const k = w.slice(i, i + n).join(" "); if (specific(k)) out.add(k); }
    }
    return [...out].sort((a, b) => b.length - a.length);
  }
  hits(a: AddressParts): AddressHit[] {
    const site = AddressIndex.phrases(a.site), side = AddressIndex.phrases(a.boundaries);
    const out: AddressHit[] = [];
    const loc: Pt[] = [];
    for (const k of site) { const p = this.places.get(k); if (p) { const s = AddressIndex.spread(p); if (s.spreadM <= 800) { out.push({ ...s, by: "locality", name: k }); loc.push(s); } } }
    for (const k of [...side, ...site]) {
      const p = this.pois.get(k);
      if (!p || k.split(" ").length < 2 && k.length < 7) continue;
      const s = AddressIndex.spread(p);
      if (s.spreadM <= 200) out.push({ ...s, by: "neighbour", name: k });
    }
    for (const k of [...site, ...side]) {
      if (!STREET.test(k)) continue;
      const pts = this.roads.get(k);
      if (!pts) continue;
      const s = AddressIndex.spread(pts.map(([lat, lng]) => ({ lat, lng })));
      out.push({ ...s, by: "street", name: k });
    }
    return out;
  }
  /** Roads as points, for finding where two named streets meet. */
  roadPoints(k: string): [number, number][] { return this.roads.get(k) ?? []; }
}
