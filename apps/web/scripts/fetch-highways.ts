/**
 * Highway / expressway line layer from OpenStreetMap (ODbL) via the public Overpass mirrors.
 * Fetches highway=motorway|trunk|primary ways that have a name or a ref inside the MMR envelope, tile by tile
 * (`out geom`, cached in data/raw/osm/highways/), merges ways that continue each other (same class, name and ref),
 * simplifies them (~9 m tolerance) and replaces the OSM features of the `highway` infra layer.
 *
 *   npm run geo:highways                    use the tile cache where present
 *   npm run geo:highways -- --refetch       ignore the cache
 *   npm run geo:highways -- --no-primary    motorway + trunk only
 *   npm run geo:highways -- --allow-partial write even if some tiles failed (default: refuse, keep old data)
 *   npm run geo:highways -- --max-minutes=9 stop fetching after N minutes (re-run to resume from the cache)
 *
 * Features: LineString, status 'operational', confidence 'indicative', source_ref = the first OSM way URL;
 * props_json = {ref, highway, osm_ways}. They are excluded from "nearby" distances (point layers only).
 */
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../src/lib/db";
import { OverpassClient, fetchTile, tileGrid, dedupeElements, type OverpassElement } from "../src/lib/geo/overpass";
import { INFRA_GEOM_COLS, infraGeomValues, lineGeometry, type Geometry } from "../src/lib/geo/geom-store";
import { mergeWays, simplify, type Coord, type OsmWay } from "../src/lib/geo/lines";

const CACHE = path.resolve(__dirname, "..", "..", "..", "data", "raw", "osm", "highways");
const MMR = { s: 18.5, w: 72.6, n: 20.25, e: 73.6 };
const STEP = 0.25;
const TOLERANCE_DEG = 0.00008; // ≈ 9 m

function arg(name: string): string | undefined {
  return process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
}

function toWays(els: OverpassElement[], classes: Set<string>): OsmWay[] {
  const out: OsmWay[] = [];
  for (const e of els) {
    if (e.type !== "way" || !e.tags || !e.geometry || !e.nodes) continue;
    const highway = e.tags.highway;
    const name = e.tags["name:en"] ?? e.tags.name ?? null;
    const ref = e.tags.ref ?? null;
    if (!classes.has(highway) || (!name && !ref)) continue;
    // `out geom` can contain null entries for nodes outside the server's extract; skip such ways.
    if (e.geometry.some((g) => g == null)) continue;
    const coords = e.geometry.map((g) => [g!.lon, g!.lat] as Coord);
    out.push({ id: e.id, nodes: e.nodes, coords, tags: { highway, name: name?.trim() || null, ref: ref?.trim() || null } });
  }
  return out;
}

async function main() {
  const refetch = process.argv.includes("--refetch");
  const allowPartial = process.argv.includes("--allow-partial");
  const classes = new Set(process.argv.includes("--no-primary") ? ["motorway", "trunk"] : ["motorway", "trunk", "primary"]);
  const maxMinutes = Number(arg("max-minutes") ?? "0");
  const deadline = maxMinutes > 0 ? Date.now() + maxMinutes * 60_000 : Infinity;
  const started = Date.now();
  const re = `^(${[...classes].join("|")})$`;

  const client = new OverpassClient({
    log: (m) => console.log(m),
    politeDelayMs: 2000,
    requestTimeoutMs: 100_000,
    attemptsPerQuery: 3,
    shouldStop: () => Date.now() > deadline,
  });
  const tiles = tileGrid(MMR, STEP);
  const elements: OverpassElement[] = [];
  let ok = 0, cached = 0;
  const failed: string[] = [];
  let consecutiveDead = 0;
  console.log(`Highways (${[...classes].join(", ")}): ${tiles.length} tiles of ${STEP}°`);
  for (const [i, t] of tiles.entries()) {
    const r = await fetchTile(t, {
      client,
      cacheDir: CACHE,
      // Cache key includes the class set so --no-primary and the full run do not share files.
      cachePrefix: `hw_${[...classes].join("-")}`,
      refetch,
      maxSplitDepth: 2,
      shouldStop: () => Date.now() > deadline,
      buildQuery: (bbox) =>
        `[out:json][timeout:90];(way["highway"~"${re}"]["name"](${bbox});way["highway"~"${re}"]["ref"](${bbox}););out body geom;`,
      log: (m) => console.log(m),
    });
    elements.push(...r.elements);
    if (r.ok) {
      ok++;
      if (r.fromCache) cached++;
      else console.log(`  [${i + 1}/${tiles.length}] ${t.s},${t.w}: ${r.elements.length} ways`);
    } else failed.push(`${t.s},${t.w} (${r.failedLeaves.length} sub-tile(s) missing: ${r.error ?? "?"})`);
    // Circuit breaker: when several tiles in a row fail completely, the mirrors are down. Stop instead of
    // hammering them; the cache keeps what was fetched and a later re-run resumes.
    const outOfTime = Date.now() > deadline;
    consecutiveDead = !r.ok && !outOfTime && r.elements.length === 0 && !r.fromCache ? consecutiveDead + 1 : 0;
    if (outOfTime && !r.fromCache) {
      console.log(`Time budget of ${maxMinutes} min used; stopping fetch (re-run to resume from the cache).`);
      break;
    }
    if (consecutiveDead >= 3) {
      console.log("3 tiles in a row failed completely: Overpass mirrors appear to be down. Stopping fetch; re-run later to resume.");
      break;
    }
    if (client.allBlocked) {
      console.log("All Overpass endpoints refuse this client; stopping fetch.");
      break;
    }
  }
  const unattempted = tiles.length - ok - failed.length;
  const complete = failed.length === 0 && unattempted === 0;

  const ways = toWays(dedupeElements(elements), classes);
  const merged = mergeWays(ways)
    .map((m) => ({ ...m, coords: simplify(m.coords, TOLERANCE_DEG) }))
    .map((m) => ({ ...m, geo: lineGeometry(m.coords) }))
    .filter((m): m is typeof m & { geo: Geometry } => m.geo != null);
  const byClass: Record<string, number> = {};
  for (const m of merged) byClass[m.highway] = (byClass[m.highway] ?? 0) + 1;
  const vertices = merged.reduce((n, m) => n + m.coords.length, 0);

  const summary: Record<string, unknown> = {
    tiles: tiles.length, tilesOk: ok, tilesFromCache: cached, tilesFailed: failed.length, tilesNotAttempted: unattempted,
    overpassRequests: client.stats, osmWays: ways.length, mergedLines: merged.length, linesByClass: byClass, vertices,
    minutes: Math.round((Date.now() - started) / 6000) / 10,
  };
  if (!complete && !allowPartial) {
    console.log("\n=== Summary (fetch incomplete: layer NOT replaced; re-run to resume from the cache) ===");
    console.log(JSON.stringify(summary, null, 2));
    if (failed.length) console.log("Failed tiles:\n  " + failed.join("\n  "));
    process.exitCode = 2;
    return;
  }

  const [[src]] = await pool().query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'osm'");
  const [[layer]] = await pool().query<RowDataPacket[]>("SELECT id FROM infra_layers WHERE code = 'highway'");
  if (!src || !layer) throw new Error("OSM source or 'highway' layer missing: run `npm run db:migrate` (007_highway_layer.sql)");
  const conn = await pool().getConnection();
  try {
    await conn.beginTransaction();
    await conn.query("DELETE FROM infra_features WHERE layer_id = ? AND source_id = ?", [layer.id, src.id]);
    for (let i = 0; i < merged.length; i += 200) {
      const batch = merged.slice(i, i + 200);
      await conn.query(
        `INSERT INTO infra_features (layer_id, name, status, expected_year, ${INFRA_GEOM_COLS}, confidence, source_id, source_ref, props_json, retrieved_at)
         VALUES ${batch.map(() => "(?, ?, 'operational', NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'indicative', ?, ?, ?, UTC_TIMESTAMP())").join(",")}`,
        batch.flatMap((m) => [
          layer.id,
          (m.name ?? m.ref)?.slice(0, 200) ?? null,
          ...infraGeomValues(m.geo),
          src.id,
          `https://www.openstreetmap.org/way/${m.wayIds[0]}`,
          JSON.stringify({ ref: m.ref, highway: m.highway, osm_ways: m.wayIds.slice(0, 500) }),
        ]),
      );
    }
    await conn.commit();
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
  Object.assign(summary, { coverage: complete ? "complete" : "PARTIAL (--allow-partial)", featuresWritten: merged.length });
  console.log("\n=== Summary ===");
  console.log(JSON.stringify(summary, null, 2));
  if (failed.length) console.log("Failed tiles:\n  " + failed.join("\n  "));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
