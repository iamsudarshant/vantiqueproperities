/**
 * Agent H: compute location_context (POIs within 2 km) for every registration with coordinates, validate the
 * coordinates against district / pincode polygons (flags → conflict_log), and record each task in pipeline_jobs.
 *
 *   npm run sources:location                         stations, airports, highways from infra_features
 *   npm run sources:location -- --with-osm           also schools, hospitals, malls from OSM Overpass (cached tiles)
 *   npm run sources:location -- --rera=P51800046272  only these registrations (comma-separated)
 *   npm run sources:location -- --with-osm --refetch --max-minutes=10
 *
 * Coordinates come from rera_project_details (MahaRERA filing) or from an approved projects.lat/lng; projects whose
 * location is still pending are skipped (no coordinates are inferred). Overpass: maps.mail.ru and overpass.kumi.systems
 * mirrors only (overpass-api.de refuses this client), 0.1° tiles cached in data/raw/osm/poi/, ≥ 2.5 s between
 * requests. Failed tiles are reported and the OSM part is skipped for projects in them; nothing is invented.
 */
import path from "node:path";
import { pool } from "../src/lib/db";
import { fetchTile, OverpassClient, dedupeElements, type BBox, type OverpassElement } from "../src/lib/geo/overpass";
import { bboxAround } from "../src/lib/sources/geo-math";
import { listLocatedRegistrations, runLocationContext } from "../src/lib/sources/location";
import { osmPoiFromElement, overpassPoiQuery, POI_RADIUS_M, type OsmPoi } from "../src/lib/sources/location-rules";
import { audit, recordJob } from "../src/lib/sources/store";

const CACHE = path.resolve(__dirname, "..", "..", "..", "data", "raw", "osm", "poi");
const ENDPOINTS = ["https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass.kumi.systems/api/interpreter"];
const STEP = 0.1;

const arg = (name: string) => process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);

/** 0.1° tiles covering every point's 2 km neighbourhood. */
function tilesFor(points: { lat: number; lng: number }[]): BBox[] {
  const keys = new Map<string, BBox>();
  const snap = (x: number) => Math.floor(x / STEP) * STEP;
  for (const p of points) {
    const b = bboxAround(p.lat, p.lng, POI_RADIUS_M);
    for (let s = snap(b.s); s <= b.n; s += STEP) {
      for (let w = snap(b.w); w <= b.e; w += STEP) {
        const t = { s: +s.toFixed(4), w: +w.toFixed(4), n: +(s + STEP).toFixed(4), e: +(w + STEP).toFixed(4) };
        keys.set(`${t.s}_${t.w}`, t);
      }
    }
  }
  return [...keys.values()];
}

async function fetchOsmPois(points: { lat: number; lng: number }[], refetch: boolean, deadline: number) {
  const client = new OverpassClient({
    endpoints: ENDPOINTS, politeDelayMs: 2500, requestTimeoutMs: 100_000, attemptsPerQuery: 3,
    shouldStop: () => Date.now() > deadline, log: (m) => console.log(m),
  });
  const tiles = tilesFor(points);
  console.log(`OSM POIs: ${tiles.length} tile(s) of ${STEP}°`);
  const els: OverpassElement[] = [];
  const failed: BBox[] = [];
  let cached = 0;
  for (const t of tiles) {
    const r = await fetchTile(t, {
      client, cacheDir: CACHE, cachePrefix: "poi", refetch, maxSplitDepth: 2, buildQuery: overpassPoiQuery,
      shouldStop: () => Date.now() > deadline, log: (m) => console.log(m),
    });
    els.push(...r.elements);
    if (r.fromCache) cached++;
    failed.push(...r.failedLeaves);
    if (client.allBlocked) {
      console.log("Every Overpass mirror refused this client; stopping the OSM part.");
      break;
    }
  }
  const pois = dedupeElements(els).map(osmPoiFromElement).filter((p): p is OsmPoi => p != null);
  return { pois, tiles: tiles.length, cached, failed, stats: client.stats };
}

async function main() {
  const withOsm = process.argv.includes("--with-osm");
  const refetch = process.argv.includes("--refetch");
  const maxMinutes = Number(arg("max-minutes") ?? "0");
  const deadline = maxMinutes > 0 ? Date.now() + maxMinutes * 60_000 : Infinity;
  const reraIds = arg("rera")?.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const started = Date.now();

  const located = await listLocatedRegistrations(reraIds);
  console.log(`Registrations with coordinates: ${located.length}${reraIds ? ` (of ${reraIds.length} requested)` : ""}`);
  if (!located.length) {
    console.log("Nothing to compute: no registration has coordinates yet (rera_project_details lat/long or an approved project location).");
    await audit(null, null, "sources.location_context_run", "location_context", null, { located: 0, note: "no located registrations" });
    return;
  }

  let osm: Awaited<ReturnType<typeof fetchOsmPois>> | null = null;
  if (withOsm) {
    osm = await fetchOsmPois(located, refetch, deadline);
    console.log(`OSM: ${osm.pois.length} POI(s); ${osm.cached}/${osm.tiles} tile(s) from cache; ${osm.failed.length} failed tile(s); requests ${JSON.stringify(osm.stats)}`);
  }
  // Registrations whose 2 km circle touches a failed tile get no OSM rows this run (partial data would look complete).
  const failed = osm?.failed ?? [];
  const inFailed = (lat: number, lng: number) => failed.some((t) => lat >= t.s - 0.02 && lat <= t.n + 0.02 && lng >= t.w - 0.02 && lng <= t.e + 0.02);
  const complete = osm ? located.filter((r) => !inFailed(r.lat, r.lng)).map((r) => r.reraId) : located.map((r) => r.reraId);
  const incomplete = located.filter((r) => !complete.includes(r.reraId)).map((r) => r.reraId);

  // (An empty reraIds list means "all", so only call with a non-empty list.)
  const stats = complete.length
    ? await runLocationContext({ reraIds: complete, osmPois: osm ? osm.pois : null, log: (m) => console.log(m) })
    : { located: 0, withPois: 0, poiRows: 0, byType: {} as Record<string, number>, flagged: 0, flagsNew: 0, failed: [] as { reraId: string; error: string }[] };
  if (incomplete.length) {
    console.log(`${incomplete.length} registration(s) near failed OSM tiles: infra POIs only.`);
    const s2 = await runLocationContext({ reraIds: incomplete, osmPois: null });
    stats.located += s2.located;
    stats.withPois += s2.withPois;
    stats.poiRows += s2.poiRows;
    stats.flagged += s2.flagged;
    stats.flagsNew += s2.flagsNew;
    stats.failed.push(...s2.failed);
    for (const [k, v] of Object.entries(s2.byType)) stats.byType[k] = (stats.byType[k] ?? 0) + v;
    // Record the OSM failure honestly (schools / hospitals / malls not checked for these registrations).
    for (const reraId of incomplete) {
      await recordJob(null, {
        phase: 5, agent: "H", entityType: "rera", entityId: reraId, source: "osm", status: "failed", errorCode: "overpass_unavailable",
        result: { note: "Overpass tile(s) failed; schools, hospitals and malls not checked this run", endpoints: ENDPOINTS },
      });
    }
  }

  const summary = {
    located: located.length, withPois: stats.withPois, poiRows: stats.poiRows, byType: stats.byType, flagged: stats.flagged, flagsNew: stats.flagsNew,
    failed: stats.failed.length, osm: osm ? { pois: osm.pois.length, tiles: osm.tiles, failedTiles: osm.failed.length } : null,
    seconds: Math.round((Date.now() - started) / 1000),
  };
  console.log(JSON.stringify(summary, null, 2));
  for (const f of stats.failed.slice(0, 20)) console.log(`  failed ${f.reraId}: ${f.error}`);
  await audit(null, null, "sources.location_context_run", "location_context", null, summary);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
