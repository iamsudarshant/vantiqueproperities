/**
 * Coordinates published on a developer's own page (pure, unit-tested):
 *  - schema.org GeoCoordinates in JSON-LD ("geo": {"latitude": …, "longitude": …}) and microdata (itemprop=latitude/longitude);
 *  - geo meta tags (geo.position, ICBM, place:location:latitude/longitude);
 *  - embedded map iframes and map links on the page: Google Maps embed `!2d<lng>!3d<lat>` / `!3d<lat>!4d<lng>`,
 *    `@lat,lng,`, `q=` / `ll=` / `center=` / `query=` / `daddr=` / `destination=` `lat,lng`;
 *    OpenStreetMap `mlat=&mlon=`, `marker=lat,lng`, `#map=z/lat/lng`;
 *  - data-lat/data-lng attributes and LatLng(lat, lng) calls in inline scripts.
 *
 * Parsing the developer's own HTML is not use of any map provider's service; nothing is requested from Google.
 * Points outside the MMR envelope are ignored; points with fewer than 5 decimals or at a known city centroid are
 * flagged coarse and never published as a pin.
 */

export type ExtractedCoord = {
  lat: number;
  lng: number;
  kind: "schema_geo" | "meta_geo" | "map_embed" | "map_link" | "script";
  /** The matched text (≤ 160 chars), kept as evidence. */
  excerpt: string;
  /** < 5 decimals (≥ ~1 m … 1 km resolution, typical of a hand-typed city centre), or a known city/node centroid. */
  coarse: boolean;
};

/**
 * Default centres that map widgets and geocoders use for a city or node (Google's "Mumbai" pin 19.0760, 72.8777,
 * Wikipedia's city coordinates, …). A page showing one of these has no project location.
 */
export const KNOWN_CENTROIDS: Array<[string, number, number]> = [
  ["Mumbai", 19.076, 72.8777], ["Mumbai", 18.975, 72.8258], ["Mumbai", 18.9667, 72.8333], ["Mumbai", 19.0728, 72.8826],
  ["Thane", 19.2183, 72.9781], ["Navi Mumbai", 19.033, 73.0297], ["Kalyan", 19.2437, 73.1355], ["Dombivli", 19.2094, 73.0939],
  ["Panvel", 18.9894, 73.1175], ["Vasai-Virar", 19.3919, 72.8397], ["Mira-Bhayandar", 19.2952, 72.8544], ["Bhiwandi", 19.2813, 73.0483],
  ["Ulhasnagar", 19.2215, 73.1645], ["Badlapur", 19.1551, 73.2654], ["Kharghar", 19.0473, 73.0699], ["Pune", 18.5204, 73.8567],
];

export function isKnownCentroid(lat: number, lng: number, withinM = 300): boolean {
  return KNOWN_CENTROIDS.some(([, a, b]) => Math.hypot((lat - a) * 111_000, (lng - b) * 105_000) <= withinM);
}

export const MMR_ENVELOPE = { s: 18.0, n: 20.5, w: 72.0, e: 74.0 };

const NUM = String.raw`(-?\d{1,3}\.\d+)`;

function decimals(s: string): number {
  return (s.split(".")[1] ?? "").length;
}

export function inMmrEnvelope(lat: number, lng: number): boolean {
  return lat >= MMR_ENVELOPE.s && lat <= MMR_ENVELOPE.n && lng >= MMR_ENVELOPE.w && lng <= MMR_ENVELOPE.e;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/gi, "&")
    .replace(/&#0*44;|&comma;/gi, ",")
    .replace(/&#0*33;|&excl;/gi, "!")
    .replace(/%2C/gi, ",")
    .replace(/%21/gi, "!")
    .replace(/%40/gi, "@")
    .replace(/\\u0026/gi, "&")
    .replace(/\\\//g, "/");
}

type Rule = { kind: ExtractedCoord["kind"]; re: RegExp; order: "latlng" | "lnglat" };

/** Exported for tests. Each regex captures two numbers; `order` says which is which. */
export const COORD_RULES: Rule[] = [
  // JSON-LD: "geo":{"@type":"GeoCoordinates","latitude":"19.2","longitude":"72.9"} (either key order, quoted or not)
  { kind: "schema_geo", re: new RegExp(String.raw`"latitude"\s*:\s*"?${NUM}"?\s*,\s*"longitude"\s*:\s*"?${NUM}"?`, "gi"), order: "latlng" },
  { kind: "schema_geo", re: new RegExp(String.raw`"longitude"\s*:\s*"?${NUM}"?\s*,\s*"latitude"\s*:\s*"?${NUM}"?`, "gi"), order: "lnglat" },
  // Microdata
  {
    kind: "schema_geo",
    re: new RegExp(String.raw`itemprop=["']latitude["'][^>]*content=["']${NUM}["'][\s\S]{0,300}?itemprop=["']longitude["'][^>]*content=["']${NUM}["']`, "gi"),
    order: "latlng",
  },
  // <meta name="geo.position" content="19.2;72.9">, <meta name="ICBM" content="19.2, 72.9">
  { kind: "meta_geo", re: new RegExp(String.raw`name=["'](?:geo\.position|ICBM)["'][^>]*content=["']\s*${NUM}\s*[;,]\s*${NUM}`, "gi"), order: "latlng" },
  {
    kind: "meta_geo",
    re: new RegExp(String.raw`property=["']place:location:latitude["'][^>]*content=["']${NUM}["'][\s\S]{0,200}?property=["']place:location:longitude["'][^>]*content=["']${NUM}["']`, "gi"),
    order: "latlng",
  },
  // Google Maps embed pb: …!2d72.97!3d19.21… (2d = lng, 3d = lat) and place pins …!3d19.21!4d72.97…
  { kind: "map_embed", re: new RegExp(String.raw`!2d${NUM}!3d${NUM}`, "g"), order: "lnglat" },
  { kind: "map_embed", re: new RegExp(String.raw`!3d${NUM}!4d${NUM}`, "g"), order: "latlng" },
  // OpenStreetMap embeds / links
  { kind: "map_embed", re: new RegExp(String.raw`[?&]marker=${NUM},${NUM}`, "g"), order: "latlng" },
  { kind: "map_link", re: new RegExp(String.raw`[?&]mlat=${NUM}&mlon=${NUM}`, "g"), order: "latlng" },
  { kind: "map_link", re: new RegExp(String.raw`#map=\d{1,2}/${NUM}/${NUM}`, "g"), order: "latlng" },
  // Map URLs: /@19.21,72.97,15z ; ?q=19.21,72.97 ; ll= ; center= ; query= ; daddr= ; destination=
  { kind: "map_link", re: new RegExp(String.raw`/@${NUM},${NUM},\d`, "g"), order: "latlng" },
  { kind: "map_link", re: new RegExp(String.raw`[?&](?:q|ll|sll|center|query|daddr|destination)=(?:loc:)?${NUM}\s*,\s*${NUM}`, "g"), order: "latlng" },
  // Inline scripts / attributes
  { kind: "script", re: new RegExp(String.raw`data-lat(?:itude)?=["']${NUM}["'][^>]{0,200}?data-(?:lng|lon|long|longitude)=["']${NUM}["']`, "gi"), order: "latlng" },
  { kind: "script", re: new RegExp(String.raw`LatLng\(\s*${NUM}\s*,\s*${NUM}\s*\)`, "g"), order: "latlng" },
  { kind: "script", re: new RegExp(String.raw`\blat\s*:\s*${NUM}\s*,\s*(?:lng|lon)\s*:\s*${NUM}`, "g"), order: "latlng" },
];

/** All distinct coordinates inside the MMR envelope found in a page's HTML. */
export function extractCoordinates(html: string): ExtractedCoord[] {
  const text = decodeHtml(html);
  const out: ExtractedCoord[] = [];
  const seen = new Set<string>();
  for (const rule of COORD_RULES) {
    rule.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.re.exec(text))) {
      const [a, b] = [m[1], m[2]];
      const [latS, lngS] = rule.order === "latlng" ? [a, b] : [b, a];
      const lat = Number(latS);
      const lng = Number(lngS);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !inMmrEnvelope(lat, lng)) continue;
      const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ lat, lng, kind: rule.kind, excerpt: m[0].slice(0, 160), coarse: Math.min(decimals(latS), decimals(lngS)) < 5 || isKnownCentroid(lat, lng) });
    }
  }
  return out;
}
