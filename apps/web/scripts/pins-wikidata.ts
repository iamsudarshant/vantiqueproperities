/**
 * Wikidata (CC0) building pins: one SPARQL query for buildings / residential buildings / skyscrapers /
 * apartment buildings / tower blocks with coordinates inside the MMR box, matched to pending projects with
 * the shared OSM matcher (src/lib/geo/osm-match: name key, single site, postcode, taluka, developer bonus).
 * Candidates go to location_candidates (method 'geocoder', source 'wikidata', source_ref = Wikidata URL)
 * for Admin → Location review. Publishes nothing. See docs/PINS.md.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/pins-wikidata.ts [--refetch] [--dry-run]
 */
import path from "node:path";
import { pool } from "../src/lib/db";
import { indexFeatures, matchProject, scoreBand, type Candidate } from "../src/lib/geo/osm-match";
import { ACTIVE_STATUSES, loadMatchContext, sourceId, toMatchInput } from "../src/lib/pins/context";
import { buildingsQuery, fetchSparql, parseBuildings } from "../src/lib/pins/wikidata";
import { writeCandidates } from "../src/lib/pins/write";

const CACHE = path.resolve(__dirname, "..", "..", "..", "data", "raw", "wikidata", "mmr-buildings.json");

async function main() {
  const refetch = process.argv.includes("--refetch");
  const dryRun = process.argv.includes("--dry-run");
  const { json, fromCache, retrievedAt } = await fetchSparql(buildingsQuery(), { cacheFile: CACHE, refetch, log: console.log });
  const features = parseBuildings(json);
  const idx = indexFeatures(features);
  const ctx = await loadMatchContext();
  const src = await sourceId("wikidata");

  const all: Candidate[] = [];
  let matched = 0, active = 0;
  const byBand: Record<string, number> = { high: 0, medium: 0, low: 0 };
  for (const p of ctx.projects) {
    const cands = matchProject(toMatchInput(p, ctx), idx);
    if (!cands.length) continue;
    matched++;
    if (ACTIVE_STATUSES.has(p.derivedStatus)) active++;
    for (const c of cands) {
      byBand[scoreBand(c.score)]++;
      all.push({ ...c, evidence: { ...c.evidence, osmKind: "wikidata_building" } });
      console.log(`  ${c.score.toFixed(2)}  #${p.id} ${p.name}  →  ${c.evidence.osmName}  ${c.sourceRef}`);
    }
  }
  // A Wikidata pin within 100 m of a pending pin from another source adds nothing but would block bulk approval.
  const st = await writeCandidates(all, { method: "geocoder", sourceId: src, pruneStale: true, skipNearOtherSourceM: 100, dryRun });
  console.log("\n=== Summary ===");
  console.log(
    JSON.stringify(
      {
        wikidataRetrievedAt: retrievedAt,
        fromCache,
        wikidataBuildings: features.length,
        pendingProjects: ctx.projects.length,
        projectsMatched: matched,
        projectsMatchedOngoingOrExtended: active,
        candidatesByBand: { "high (>=0.85)": byBand.high, "medium (0.70-0.84)": byBand.medium, "low (<0.70)": byBand.low },
        dryRun,
        ...st,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
