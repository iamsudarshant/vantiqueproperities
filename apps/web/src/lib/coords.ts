/**
 * Parses a pasted location into { lat, lng } (admin pin tool). Accepts:
 *  - "19.18, 72.83", "19.18 72.83", "19.18,72.83", "lat 19.18 lng 72.83";
 *  - Google Maps URLs: ".../@19.18,72.83,17z", "?q=19.18,72.83", "?ll=", "query=", "!3d19.18!4d72.83";
 *  - OpenStreetMap URLs: "?mlat=19.18&mlon=72.83", "#map=18/19.18/72.83".
 * Swapped pairs (72.83, 19.18) are corrected when only one order fits India. Returns null when nothing valid is found.
 * Pure: no network access (short links such as maps.app.goo.gl cannot be expanded here).
 */
export type LatLng = { lat: number; lng: number };

const NUM = String.raw`(-?\d{1,3}(?:\.\d+)?)`;

function valid(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
}

/** India's bounding box (rough): used only to fix swapped pairs. */
const inIndia = (lat: number, lng: number) => lat >= 6 && lat <= 37 && lng >= 68 && lng <= 98;

function pair(a: string, b: string): LatLng | null {
  let lat = Number(a), lng = Number(b);
  if (!valid(lat, lng)) return null;
  if (!inIndia(lat, lng) && inIndia(lng, lat)) [lat, lng] = [lng, lat];
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

export function parseCoordinates(input: string | null | undefined): LatLng | null {
  const s = String(input ?? "").trim();
  if (!s) return null;
  let decoded = s;
  try {
    decoded = decodeURIComponent(s);
  } catch {
    // keep the raw text
  }
  const patterns: RegExp[] = [
    new RegExp(String.raw`!3d${NUM}!4d${NUM}`), // Google place data (most precise: the place itself)
    new RegExp(String.raw`[?&]mlat=${NUM}&mlon=${NUM}`),
    new RegExp(String.raw`#map=\d+(?:\.\d+)?/${NUM}/${NUM}`),
    new RegExp(String.raw`[?&](?:q|ll|query|center|destination|sll)=(?:loc:)?${NUM}\s*,\s*${NUM}`),
    new RegExp(String.raw`@${NUM},${NUM}`),
    new RegExp(String.raw`lat(?:itude)?\s*[:=]?\s*${NUM}[\s,;]+(?:lng|lon|long|longitude)\s*[:=]?\s*${NUM}`, "i"),
    new RegExp(String.raw`^\(?\s*${NUM}\s*[,;\s]\s*${NUM}\s*\)?$`),
  ];
  for (const re of patterns) {
    const m = decoded.match(re);
    if (m) {
      const p = pair(m[1], m[2]);
      if (p) return p;
    }
  }
  return null;
}
