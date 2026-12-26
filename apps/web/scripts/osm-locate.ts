/**
 * OSM coordinate pilot: fetch named buildings/residential estates across MMR from the Overpass API
 * (ODbL, cached per tile in data/raw/osm/tiles/), match them to registry projects by name, and write
 * scored candidates to location_candidates for editor review. Publishes nothing. See docs/PINS.md.
 *
 *   npm run geo:osm-locate                        all projects without a location
 *   npm run geo:osm-locate -- --refetch           ignore the tile cache
 *   npm run geo:osm-locate -- --max-minutes=9     stop fetching after N minutes (re-run to resume)
 *   npm run geo:osm-locate -- --step=0.1          smaller top-level tiles (sub-tiles are cached individually)
 *   npm run geo:osm-locate -- --allow-partial     write candidates even if some tiles failed
 *   npm run geo:osm-locate -- --dry-run           match and report, write nothing
 *   npm run geo:osm-locate -- --cache-only        no network: use cached tiles only (with --allow-partial --dry-run to preview)
 *
 * Resilience: a failing tile is split into 4 sub-tiles (up to 3 levels) before it is given up; failures are
 * logged and skipped, never abort the run. Candidates are only written when every tile is available
 * (otherwise a name could look "unique" only because its twin sits in a missing tile), unless --allow-partial.
 * Stale pending OSM candidates are pruned only after a complete run.
 */
import path from "node:path";
import { pool } from "../src/lib/db";
import {
  classifyOsmTags,
  indexFeatures,
  matchProject,
  osmAltNames,
  osmDeveloperTags,
  PostcodeGrid,
  scoreBand,
  type Candidate,
  type OsmFeature,
} from "../src/lib/geo/osm-match";
import { OverpassClient, OVERPASS_ENDPOINTS, fetchTile, tileGrid, dedupeElements, type OverpassElement } from "../src/lib/geo/overpass";
import { ACTIVE_STATUSES, loadMatchContext, sourceId, toMatchInput } from "../src/lib/pins/context";
import { writeCandidates } from "../src/lib/pins/write";

const CACHE = path.resolve(__dirname, "..", "..", "..", "data", "raw", "osm", "tiles");
const MMR = { s: 18.5, w: 72.6, n: 20.25, e: 73.6 };
// Coarse tiles that split adaptively (0.2° → 0.1° → 0.05° → 0.025°) when a mirror fails or Overpass times out:
// fewer requests when the mirrors are healthy, small queries only where needed. Sub-tile results are cached
// individually, so a later run with --step=0.1 reuses them.
const DEFAULT_STEP = 0.2;
// Mumbai, Thane, Navi Mumbai core: uncached top-level tiles here are fetched as 4 quadrants straight away.
const DENSE = { s: 18.85, w: 72.75, n: 19.35, e: 73.15 };
// overpass-api.de answers 406 to this client: respected by not asking it at all.
const ENDPOINTS = OVERPASS_ENDPOINTS.filter((e) => !e.includes("overpass-api.de"));

function arg(name: string): string | undefined {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a?.slice(name.length + 3);
}

function toFeatures(els: OverpassElement[]): OsmFeature[] {
  return els.flatMap((e) => {
    const lat = e.lat ?? e.center?.lat;
    const lng = e.lon ?? e.center?.lon;
    const name = e.tags?.name;
    if (lat == null || lng == null || !name) return [];
    const f: OsmFeature = {
      osmType: e.type,
      osmId: e.id,
      name,
      lat,
      lng,
      kind: classifyOsmTags(e.tags),
      postcode: e.tags?.["addr:postcode"] ?? null,
      altNames: osmAltNames(e.tags),
      developerNames: osmDeveloperTags(e.tags),
    };
    return [f];
  });
}

async function main() {
  const refetch = process.argv.includes("--refetch");
  const allowPartial = process.argv.includes("--allow-partial");
  const dryRun = process.argv.includes("--dry-run");
  const maxMinutes = Number(arg("max-minutes") ?? "0");
  const step = Number(arg("step") ?? DEFAULT_STEP);
  const cacheOnly = process.argv.includes("--cache-only");
  const deadline = cacheOnly ? 0 : maxMinutes > 0 ? Date.now() + maxMinutes * 60_000 : Infinity;
  const started = Date.now();

  const client = new OverpassClient({
    endpoints: ENDPOINTS,
    log: (m) => console.log(m),
    politeDelayMs: 2500,
    requestTimeoutMs: 100_000,
    attemptsPerQuery: 3,
    shouldStop: () => Date.now() > deadline,
  });
  const tiles = tileGrid(MMR, step);
  const elements: OverpassElement[] = [];
  let ok = 0, cached = 0, split = 0;
  const failed: string[] = [];
  let consecutiveDead = 0;
  console.log(`OSM pilot: ${tiles.length} tiles of ${step}° over MMR${maxMinutes ? `, time budget ${maxMinutes} min` : ""}`);
  for (const [i, t] of tiles.entries()) {
    const r = await fetchTile(t, {
      client,
      cacheDir: CACHE,
      cachePrefix: "named",
      refetch,
      maxSplitDepth: 3,
      shouldStop: () => Date.now() > deadline,
      // Dense urban core: 0.2° tiles always time out there, so start at 0.1°.
      preSplit: (b, depth) => depth === 0 && b.s < DENSE.n && b.n > DENSE.s && b.w < DENSE.e && b.e > DENSE.w,
      buildQuery: (bbox) => `[out:json][timeout:90];(nwr["name"]["building"](${bbox});nwr["name"]["landuse"="residential"](${bbox}););out center tags;`,
      log: (m) => console.log(m),
    });
    elements.push(...r.elements);
    if (r.ok) {
      ok++;
      if (r.fromCache) cached++;
      if (!r.fromCache) console.log(`  [${i + 1}/${tiles.length}] ${t.s},${t.w}: ${r.elements.length} elements`);
    } else {
      failed.push(`${t.s},${t.w} (${r.failedLeaves.length} sub-tile(s) missing: ${r.error ?? "?"})`);
      if (r.elements.length) split++;
    }
    // Circuit breaker: when several tiles in a row fail completely, the mirrors are down. Stop instead of
    // hammering them; the cache keeps what was fetched and a later re-run resumes.
    const outOfTime = Date.now() > deadline;
    consecutiveDead = !r.ok && !outOfTime && r.elements.length === 0 && !r.fromCache ? consecutiveDead + 1 : 0;
    if (outOfTime && !r.fromCache && !cacheOnly) {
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

  const features = toFeatures(dedupeElements(elements));
  const named = features.filter((f) => f.kind !== "other").length;
  const complete = failed.length === 0 && unattempted === 0;

  const summary: Record<string, unknown> = {
    tiles: tiles.length,
    tilesOk: ok,
    tilesFromCache: cached,
    tilesFailed: failed.length,
    tilesPartiallyRecoveredBySplit: split,
    tilesNotAttempted: unattempted,
    overpassRequests: client.stats,
    namedFeatures: features.length,
    namedBuildingsOrEstates: named,
    minutes: Math.round((Date.now() - started) / 6000) / 10,
  };

  if (!complete && !allowPartial) {
    console.log("\n=== Summary (fetch incomplete: candidates NOT written; re-run to resume from the cache) ===");
    console.log(JSON.stringify(summary, null, 2));
    if (failed.length) console.log("Failed tiles:\n  " + failed.join("\n  "));
    process.exitCode = 2;
    return;
  }

  const idx = indexFeatures(features);
  // Postcode evidence comes from every named feature carrying addr:postcode (also non-project buildings).
  const postcodes = new PostcodeGrid(features);
  const osmSource = await sourceId("osm");
  const ctx = await loadMatchContext();

  let matched = 0, activeMatched = 0, activeHighUnique = 0;
  const byBand: Record<string, number> = { high: 0, medium: 0, low: 0 };
  const all: Candidate[] = [];
  for (const p of ctx.projects) {
    const cands = matchProject(toMatchInput(p, ctx), idx, { postcodes });
    if (!cands.length) continue;
    matched++;
    const active = ACTIVE_STATUSES.has(p.derivedStatus);
    if (active) activeMatched++;
    if (active && cands.length === 1 && cands[0].score >= 0.85) activeHighUnique++;
    for (const c of cands) byBand[scoreBand(c.score)]++;
    all.push(...cands);
  }
  // Prune only on complete coverage: a partial run must not delete candidates from tiles it did not see.
  const st = await writeCandidates(all, { method: "osm_name_match", sourceId: osmSource, pruneStale: complete, dryRun });
  Object.assign(summary, {
    coverage: complete ? "complete" : "PARTIAL (--allow-partial)",
    dryRun,
    pendingProjects: ctx.projects.length,
    indexedNameKeys: idx.size,
    featuresWithPostcode: features.filter((f) => f.postcode).length,
    projectsMatched: matched,
    projectsMatchedOngoingOrExtended: activeMatched,
    ongoingOrExtendedHighUnique: activeHighUnique,
    candidatesByBand: { "high (>=0.85)": byBand.high, "medium (0.70-0.84)": byBand.medium, "low (<0.70)": byBand.low },
    candidatesInserted: st.inserted,
    candidatesUpdated: st.updated,
    candidatesUnchanged: st.unchanged,
    staleCandidatesPruned: st.pruned,
  });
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
