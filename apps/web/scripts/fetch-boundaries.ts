/**
 * Fetches district / taluka boundary polygons from OpenStreetMap via Nominatim (ODbL) and stores
 * them in geo_boundaries. Polite use: 1 request/second, generic User-Agent, responses cached on disk
 * (data/raw/osm/nominatim/) so re-runs do not hit the service again.
 *
 *   npm run geo:boundaries            fetch missing boundaries
 *   npm run geo:boundaries -- --force refetch even if cached
 *   npm run geo:boundaries -- --overpass  also search admin_level 6–8 relations inside each district relation via
 *                                         the Overpass mirrors (for talukas Nominatim cannot find by name)
 *
 * A taluka boundary is stored only if it is an OSM boundary relation that is explicitly a taluka/tahsil/subdistrict
 * (admin_level 6, or a name / ref:LGD:subdistrict / designation saying so) whose name matches, and that overlaps
 * the district. Never a ward or locality of the same name; nothing is drawn or inferred.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../src/lib/db";
import { BOUNDARY_GEOM_COLS, boundaryValues, pointOnSurface, polygonsIntersect, type Geometry } from "../src/lib/geo/geom-store";
import type { GeoJsonPolygonish } from "../src/lib/geo/osm-match";
import { OverpassClient } from "../src/lib/geo/overpass";

const CACHE = path.resolve(__dirname, "..", "..", "..", "data", "raw", "osm", "nominatim");
const UA = "MMR-Property-Map/0.1 (open-data research; respects usage policy)";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Area = { id: number; level: string; name: string; slug: string; district: string | null; parent_id: number | null };
type NominatimHit = {
  osm_type: string; osm_id: number; display_name: string; category?: string; class?: string; type: string;
  extratags?: Record<string, string>; geojson?: { type: string; coordinates: unknown }; name?: string; lat?: string; lon?: string;
};

// Query strings per area. Mumbai City/Suburban are districts in OSM. Talukas are tagged in OSM under several
// names: "<name> Taluka", "<name> Subdistrict" (census/LGD naming, e.g. "Vasai Subdistrict"), "<name> Tahsil/Tehsil".
function queries(a: Area): string[] {
  if (a.level === "district") return [`${a.name} district, Maharashtra, India`, `${a.name}, Maharashtra, India`];
  if (a.level === "taluka") {
    const name = talukaName(a);
    return [
      `${name} taluka, ${a.district} district, Maharashtra, India`,
      `${name} tahsil, Maharashtra, India`,
      `${name} Subdistrict, ${a.district}, Maharashtra, India`,
      `${name} tehsil, ${a.district}, Maharashtra, India`,
    ];
  }
  return [];
}

const talukaName = (a: Area) => a.name.replace(/\s*\(as filed\)$/, "");

/** "Vasai Subdistrict" / "Alibag Taluka" / "Thane Tahsil" → "vasai" / "alibag" / "thane". */
function baseName(n: string): string {
  return n.toLowerCase().replace(/\b(taluka|taluk|subdistrict|sub-district|tahsil|tehsil|tahasil)\b/g, "").replace(/[^a-z]/g, "");
}

async function cachedGet<T>(cacheName: string, url: URL, force: boolean): Promise<T> {
  mkdirSync(CACHE, { recursive: true });
  const file = path.join(CACHE, `${cacheName.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}.json`);
  if (!force && existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  let res: Response | null = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(attempt === 0 ? 1100 : 10_000 * 2 ** attempt); // max 1 request/second; back off on 429/5xx
    res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en" } }).catch(() => null);
    if (res && (res.ok || ![429, 500, 502, 503, 504].includes(res.status))) break;
  }
  if (!res?.ok) throw new Error(`Nominatim ${res?.status ?? "network error"} for ${url.pathname} "${cacheName}"`);
  const json = (await res.json()) as T;
  writeFileSync(file, JSON.stringify(json));
  return json;
}

async function nominatim(q: string, force: boolean): Promise<NominatimHit[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.search = new URLSearchParams({
    q, format: "jsonv2", polygon_geojson: "1", polygon_threshold: "0.0005", extratags: "1", limit: "5", countrycodes: "in",
  }).toString();
  return cachedGet<NominatimHit[]>(q, url, force);
}

/**
 * Fallback for talukas whose boundary relation is not found by name: geocode the taluka's headquarters town,
 * then reverse-geocode that point at county zoom (= OSM admin_level 6 in India) to get the containing boundary.
 * The result is accepted only if pick() agrees (admin_level 6 relation whose name matches the taluka).
 */
async function viaHeadquarters(a: Area, force: boolean): Promise<NominatimHit[]> {
  const town = await nominatim(`${talukaName(a)}, ${a.district}, Maharashtra, India`, force);
  const place = town.find((h) => (h.category ?? h.class) === "place" && h.lat && h.lon);
  if (!place) return town; // the town search itself may already list the subdistrict relation
  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.search = new URLSearchParams({
    lat: String(place.lat), lon: String(place.lon), zoom: "8", format: "jsonv2", polygon_geojson: "1", polygon_threshold: "0.0005", extratags: "1",
  }).toString();
  const hit = await cachedGet<NominatimHit & { error?: string }>(`reverse_z8_${place.lat}_${place.lon}`, url, force);
  return hit && !hit.error ? [...town, hit] : town;
}

// Known spelling variants between the registry's taluka names and OSM/LGD names (same place, different
// transliteration). Only exact matches against these are accepted.
const SPELLINGS: Record<string, string[]> = { ambarnath: ["ambernath"], vada: ["wada"], alibag: ["alibaug"] };

function pick(hits: NominatimHit[], a: Area): NominatimHit | null {
  const polys = hits.filter((h) => h.osm_type === "relation" && /Polygon/.test(h.geojson?.type ?? "") && (h.category ?? h.class) === "boundary");
  const wantLevel = a.level === "district" ? ["5"] : ["6"];
  const levelOk = polys.filter((h) => wantLevel.includes(h.extratags?.admin_level ?? ""));
  if (a.level !== "taluka") return levelOk[0] ?? null;
  // Talukas: the relation's own name must match (never take a neighbouring taluka returned by a fuzzy search).
  const want = baseName(talukaName(a));
  const accepted = new Set([want, ...(SPELLINGS[want] ?? [])]);
  return levelOk.find((h) => accepted.has(baseName(h.name ?? h.display_name.split(",")[0]))) ?? null;
}

let overpass: OverpassClient | null = null;

/**
 * Overpass: admin boundary relations (admin_level 6–8) inside the district's OSM relation whose name starts with the
 * taluka name. Accepted only when explicitly a taluka/tahsil/subdistrict; the polygon is then fetched from Nominatim
 * (lookup by relation id) and goes through the same pick() + overlap checks as the other paths.
 */
async function viaOverpass(a: Area, force: boolean): Promise<NominatimHit[]> {
  if (!a.parent_id) return [];
  const [[prov]] = await pool().query<RowDataPacket[]>(
    `SELECT source_ref FROM field_provenance WHERE entity_type = 'geo_area' AND entity_id = ? AND field_name = 'boundary'
      ORDER BY id DESC LIMIT 1`,
    [String(a.parent_id)],
  );
  const districtRel = String(prov?.source_ref ?? "").match(/relation\/(\d+)$/)?.[1];
  if (!districtRel) return [];
  const name = talukaName(a);
  const variants = [baseName(name), ...(SPELLINGS[baseName(name)] ?? [])];
  const cacheName = `overpass_admin_${districtRel}_${variants[0]}`;
  const file = path.join(CACHE, `${cacheName}.json`);
  let rels: Array<{ id: number; tags?: Record<string, string> }>;
  if (!force && existsSync(file)) rels = JSON.parse(readFileSync(file, "utf8"));
  else {
    overpass ??= new OverpassClient({ log: (m) => console.log(m), attemptsPerQuery: 3, requestTimeoutMs: 90_000 });
    const re = variants.map((v) => v.replace(/[^a-z]/g, "")).join("|");
    const json = await overpass.query(
      `[out:json][timeout:60];rel(${districtRel});map_to_area->.d;` +
        `rel(area.d)["boundary"="administrative"]["admin_level"~"^[678]$"]["name"~"^(${re})",i];out tags;`,
    );
    rels = json.elements.map((e) => ({ id: e.id, tags: e.tags }));
    mkdirSync(CACHE, { recursive: true });
    writeFileSync(file, JSON.stringify(rels));
  }
  const isTaluka = (t: Record<string, string>) =>
    /\b(taluka|taluk|tahsil|tehsil|subdistrict)\b/i.test(`${t.name ?? ""} ${t.designation ?? ""} ${t["name:en"] ?? ""}`) || !!t["ref:LGD:subdistrict"] || t.admin_level === "6";
  const ids = rels.filter((r) => r.tags && isTaluka(r.tags) && variants.includes(baseName(r.tags["name:en"] ?? r.tags.name ?? ""))).map((r) => r.id);
  if (!ids.length) return [];
  const url = new URL("https://nominatim.openstreetmap.org/lookup");
  url.search = new URLSearchParams({
    osm_ids: ids.slice(0, 5).map((i) => `R${i}`).join(","), format: "jsonv2", polygon_geojson: "1", polygon_threshold: "0.0005", extratags: "1",
  }).toString();
  const hits = await cachedGet<NominatimHit[]>(`lookup_${ids.slice(0, 5).join("_")}`, url, force);
  // Explicit taluka relations at admin_level 7/8 are treated like level 6 for pick().
  return hits.map((h) => ({ ...h, extratags: { ...(h.extratags ?? {}), admin_level: "6" } }));
}

async function main() {
  const force = process.argv.includes("--force");
  const useOverpass = process.argv.includes("--overpass");
  const [srcRows] = await pool().query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'osm'");
  const osmSource = Number(srcRows[0].id);
  const [areas] = await pool().query<RowDataPacket[]>(
    `SELECT a.id, a.level, a.name, a.slug, a.parent_id, d.name district
       FROM geo_areas a LEFT JOIN geo_areas d ON d.id = a.parent_id AND d.level = 'district'
      WHERE a.level IN ('district','taluka')
        AND (? OR a.id NOT IN (SELECT area_id FROM geo_boundaries))
      ORDER BY a.level, a.id`,
    [force],
  );
  const missing: string[] = [];
  for (const a of areas as Area[]) {
    let hit: NominatimHit | null = null;
    try {
      for (const q of queries(a)) {
        hit = pick(await nominatim(q, force), a);
        if (hit) break;
      }
      if (!hit && a.level === "taluka") hit = pick(await viaHeadquarters(a, force), a);
      if (!hit && a.level === "taluka" && useOverpass) hit = pick(await viaOverpass(a, force), a);
    } catch (e) {
      // A service error for one area is logged and skipped (not cached), so a re-run retries it.
      missing.push(`${a.level}: ${a.name} (service error)`);
      console.log(`✗ ${a.level} ${a.name}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    // Sanity check: a taluka boundary must overlap its district's boundary (when we have one).
    if (hit?.geojson && a.level === "taluka") {
      const [parents] = await pool().query<RowDataPacket[]>(
        "SELECT b.boundary FROM geo_boundaries b JOIN geo_areas t ON t.parent_id = b.area_id WHERE t.id = ?",
        [a.id],
      );
      const cand = hit.geojson as GeoJsonPolygonish;
      const isPoly = cand.type === "Polygon" || cand.type === "MultiPolygon";
      const hits = isPoly ? parents.filter((p) => polygonsIntersect(JSON.parse(String(p.boundary)) as GeoJsonPolygonish, cand)).length : 0;
      if (parents.length > 0 && !hits) {
        console.log(`✗ ${a.level} ${a.name}: relation ${hit.osm_id} does not overlap the district; ignored`);
        hit = null;
      }
    }
    if (!hit?.geojson) {
      missing.push(`${a.level}: ${a.name}`);
      console.log(`✗ ${a.level} ${a.name}: no admin boundary found`);
      continue;
    }
    let values: ReturnType<typeof boundaryValues>;
    try {
      values = boundaryValues(hit.geojson as Geometry);
    } catch (e) {
      missing.push(`${a.level}: ${a.name}`);
      console.log(`✗ ${a.level} ${a.name}: ${e instanceof Error ? e.message : e}`);
      continue;
    }
    await pool().query(
      `INSERT INTO geo_boundaries (area_id, ${BOUNDARY_GEOM_COLS}, source_id) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE boundary = VALUES(boundary), min_lng = VALUES(min_lng), min_lat = VALUES(min_lat),
         max_lng = VALUES(max_lng), max_lat = VALUES(max_lat), source_id = VALUES(source_id)`,
      [a.id, ...values, osmSource],
    );
    // Label point = point on surface (inside the polygon), for map labels only.
    const label = pointOnSurface(hit.geojson as GeoJsonPolygonish);
    if (label) await pool().query("UPDATE geo_areas SET label_lng = ?, label_lat = ? WHERE id = ?", [label[0], label[1], a.id]);
    await pool().query(
      `INSERT INTO field_provenance (entity_type, entity_id, field_name, value_json, source_id, source_ref, retrieved_at, confidence)
       VALUES ('geo_area', ?, 'boundary', NULL, ?, ?, UTC_TIMESTAMP(), 'indicative')`,
      [String(a.id), osmSource, `https://www.openstreetmap.org/relation/${hit.osm_id}`],
    );
    console.log(`✓ ${a.level} ${a.name} ← relation ${hit.osm_id} (${hit.display_name.slice(0, 60)})`);
  }
  console.log(`\nDone. ${missing.length} without boundary${missing.length ? ": " + missing.join("; ") : ""}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
