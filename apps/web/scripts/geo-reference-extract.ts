/**
 * Streets, places, landmarks and coastline inside MMR from the local Geofabrik extract (ODbL), for checking pins and matching addresses.
 *
 *   npx tsx scripts/geo-reference-extract.ts        no network; reads the newest data/raw/geoverify/extract/*.osm.pbf
 * Output: data/raw/geoverify/osm-mmr-reference.json (read by scripts/locations-recover.ts).
 */
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MMR_BBOX as B, normPostcode, placeNamesOf } from "../src/lib/geoverify/osm-extract";
import { readPbf, type Tags } from "../src/lib/geoverify/osm-pbf";
import { GEOVERIFY_DIR, OSM_REFERENCE_FILE } from "../src/lib/geoverify/paths";

const dir = path.join(GEOVERIFY_DIR, "extract");
const file = path.join(dir, readdirSync(dir).filter((f) => f.endsWith(".osm.pbf")).sort().at(-1)!);
const inBox = (lat: number, lng: number) => lat >= B.s && lat <= B.n && lng >= B.w && lng <= B.e;
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const names = (t: Tags) => [...new Set(["name", "name:en", "alt_name", "old_name", "official_name", "short_name"].flatMap((k) => (t[k] ? t[k].split(";") : [])).map((x) => x.trim()).filter(Boolean))];
const isPoi = (t: Tags) => !!t.name && !t.highway && !t.place && !t.boundary && !t.route && !t.waterway && !t.railway?.match(/^(rail|subway|monorail)$/) && (t.amenity || t.building || t.landuse || t.leisure || t.railway || t.shop || t.tourism || t.office);

type Way = { kind: "road" | "coast" | "poi" | "land"; names: string[]; refs: number[]; place?: string };
const ways: Way[] = [];
const need = new Map<number, [number, number] | null>();
readPbf(file, {
  way: (w) => {
    const t = w.tags;
    const kind = t.natural === "coastline" ? "coast" : t.highway ? (t.name ? "road" : "land") : t.place && placeNamesOf(t).length ? "poi" : isPoi(t) ? "poi" : null;
    if (!kind) return;
    // Unnamed roads are kept only as "there is land here" evidence, so a few points are enough.
    const refs = kind === "land" ? w.refs.filter((_, i) => i % 6 === 0) : kind === "poi" ? w.refs.slice(0, 40) : w.refs;
    ways.push({ kind, names: names(t), refs, place: t.place });
    for (const r of refs) need.set(r, null);
  },
});
const places: { names: string[]; type: string; lat: number; lng: number }[] = [];
const pois: { names: string[]; lat: number; lng: number }[] = [];
const postcodes: { postcode: string; lat: number; lng: number }[] = [];
readPbf(file, {
  node: (n) => {
    if (!inBox(n.lat, n.lng)) return;
    if (need.has(n.id)) need.set(n.id, [r6(n.lat), r6(n.lng)]);
    const t = n.tags;
    if (!t) return;
    const pc = normPostcode(t["addr:postcode"]);
    if (pc) postcodes.push({ postcode: pc, lat: r6(n.lat), lng: r6(n.lng) });
    const pn = placeNamesOf(t);
    if (pn.length) places.push({ names: pn, type: t.place, lat: r6(n.lat), lng: r6(n.lng) });
    else if (isPoi(t)) pois.push({ names: names(t), lat: r6(n.lat), lng: r6(n.lng) });
  },
});
const roads: { names: string[]; line: [number, number][] }[] = [], coast: [number, number][][] = [], land: [number, number][] = [];
for (const w of ways) {
  const line = w.refs.map((r) => need.get(r)).filter((x): x is [number, number] => !!x);
  if (!line.length) continue;
  if (w.kind === "coast") coast.push(line);
  else if (w.kind === "land") land.push(...line);
  else if (w.kind === "road") roads.push({ names: w.names, line });
  else {
    const lat = r6(line.reduce((s, p) => s + p[0], 0) / line.length), lng = r6(line.reduce((s, p) => s + p[1], 0) / line.length);
    if (w.place) places.push({ names: w.names, type: w.place, lat, lng });
    else pois.push({ names: w.names, lat, lng });
  }
}
writeFileSync(OSM_REFERENCE_FILE, JSON.stringify({ source: path.basename(file), licence: "© OpenStreetMap contributors, ODbL 1.0", roads, places, pois, postcodes, coast, land }));
console.log(path.basename(file), { roads: roads.length, places: places.length, pois: pois.length, postcodes: postcodes.length, coast: coast.length, land: land.length });
