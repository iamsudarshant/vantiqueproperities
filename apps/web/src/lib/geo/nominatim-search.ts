import "server-only";

/**
 * Address search for the admin pin tool (Nominatim / OpenStreetMap, ODbL). Usage policy
 * (https://operations.osmfoundation.org/policies/nominatim/):
 *  - at most 1 request per second for the whole server (requests queue behind each other);
 *  - results cached (in memory, 24 h), so repeated searches do not hit the service again;
 *  - a descriptive User-Agent, and NO user or personal data: only the search text, the country and the MMR viewbox
 *    are sent (no cookies, no e-mail, no referer, no client IP forwarding).
 */
export const NOMINATIM_UA = "VPapp-geoverify/1.0";
const ENDPOINT = process.env.NOMINATIM_URL || "https://nominatim.openstreetmap.org/search";
/** MMR (Palghar to Raigad): west, north, east, south, as Nominatim expects. */
export const MMR_VIEWBOX = "72.60,20.25,73.70,18.30";
const MIN_INTERVAL_MS = 1100;
const TTL_MS = 24 * 3600_000;
const MAX_CACHE = 500;

export type PlaceResult = { label: string; lat: number; lng: number; type: string; osm: string | null };

const cache = new Map<string, { at: number; results: PlaceResult[] }>();
let chain: Promise<unknown> = Promise.resolve();
let lastCall = 0;

/** Normalised cache key: case, spacing and punctuation do not matter. */
export function searchKey(q: string): string {
  return q.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/** Queues `fn` so calls start at least MIN_INTERVAL_MS apart (process-wide). */
function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(async () => {
    const wait = lastCall + MIN_INTERVAL_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastCall = Date.now();
    return fn();
  });
  chain = run.catch(() => {});
  return run;
}

type Raw = { lat: string; lon: string; display_name: string; type?: string; addresstype?: string; osm_type?: string; osm_id?: number };

export async function searchPlaces(qRaw: string, fetchImpl: typeof fetch = fetch): Promise<PlaceResult[]> {
  const q = qRaw.replace(/\s+/g, " ").trim().slice(0, 120);
  const key = searchKey(q);
  if (key.length < 3) return [];
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.results;
  const url = new URL(ENDPOINT);
  url.search = new URLSearchParams({
    q, format: "jsonv2", countrycodes: "in", viewbox: MMR_VIEWBOX, bounded: "1", limit: "6", addressdetails: "0", "accept-language": "en",
  }).toString();
  const res = await throttled(() =>
    fetchImpl(url, { headers: { "User-Agent": NOMINATIM_UA, Accept: "application/json" }, referrerPolicy: "no-referrer", cache: "no-store", signal: AbortSignal.timeout(10_000) }),
  );
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const raw = (await res.json()) as Raw[];
  const results = (Array.isArray(raw) ? raw : []).flatMap((r) => {
    const lat = Number(r.lat), lng = Number(r.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
    return [{
      label: String(r.display_name ?? "").replace(/, India$/, "").slice(0, 200),
      lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6,
      type: String(r.addresstype ?? r.type ?? "place"),
      osm: r.osm_type && r.osm_id ? `https://www.openstreetmap.org/${r.osm_type}/${r.osm_id}` : null,
    }];
  });
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), results });
  return results;
}

/** Test hook. */
export function _resetNominatimForTests() {
  cache.clear();
  lastCall = 0;
  chain = Promise.resolve();
}
