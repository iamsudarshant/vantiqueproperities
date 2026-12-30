/**
 * Address geocoding pilot: for projects whose location is still pending and that have an address
 * (editor-entered or approved from an official site), ask Nominatim (OSM) for coordinates and write
 * scored candidates to location_candidates (method 'geocoder') for Admin → Location review. Publishes nothing.
 *
 *   npm run enrich:geocode                  up to 200 projects
 *   npm run enrich:geocode -- --limit 20
 *   npm run enrich:geocode -- --dry-run     print candidates, write nothing
 *   npm run enrich:geocode -- --refetch     ignore the on-disk cache
 *
 * Nominatim usage policy: ≤ 1 request/second, generic User-Agent, responses cached in data/raw/nominatim-geocode/.
 * Only results inside the project's district boundary and at street level or finer are kept.
 */
import path from "node:path";
import type { ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { pool } from "../src/lib/db";
import { buildGeocodeQuery, NominatimClient, scoreResults } from "../src/lib/enrich/geocode";
import type { GeoJsonPolygonish } from "../src/lib/geo/osm-match";
import { needsPinSql } from "../src/lib/area-pin";

const CACHE = path.resolve(__dirname, "..", "..", "..", "data", "raw", "nominatim-geocode");

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const limit = Math.max(1, Math.min(2000, Number(arg("--limit") ?? 200)));
  const dryRun = process.argv.includes("--dry-run");
  const refetch = process.argv.includes("--refetch");

  const [[src]] = await pool().query<RowDataPacket[]>("SELECT id FROM sources WHERE code = 'nominatim'");
  if (!src) throw new Error("Source 'nominatim' missing: run npm run db:migrate.");
  const [districts] = await pool().query<RowDataPacket[]>(
    "SELECT b.area_id, b.boundary g FROM geo_boundaries b JOIN geo_areas a ON a.id = b.area_id WHERE a.level = 'district'",
  );
  const polyByDistrict = new Map<number, GeoJsonPolygonish>(districts.map((d) => [Number(d.area_id), JSON.parse(String(d.g))]));

  // Pending projects with an address and no pending geocoder candidate yet; active projects first.
  const [projects] = await pool().query<RowDataPacket[]>(
    `SELECT p.id, p.name, p.address, p.pincode, p.district_id FROM projects p
      WHERE ${needsPinSql()} AND p.address IS NOT NULL AND TRIM(p.address) <> '' AND p.district_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM location_candidates c WHERE c.project_id = p.id AND c.method = 'geocoder' AND c.status = 'pending' AND c.source_id = ?)
      ORDER BY p.derived_status IN ('ongoing','ongoing_extended') DESC, p.id LIMIT ?`,
    [src.id, limit],
  );
  console.log(`${projects.length} project(s) with an address and a pending location`);
  const client = new NominatimClient(CACHE);
  let withCandidate = 0, inserted = 0, noResult = 0;
  for (const p of projects) {
    const query = buildGeocodeQuery(String(p.address), p.pincode);
    let results;
    try {
      results = await client.search(query, { refetch });
    } catch (e) {
      console.error(`Stopping: ${e instanceof Error ? e.message : e}`);
      process.exitCode = 1;
      break;
    }
    const cands = scoreResults(results, { query, pincode: p.pincode, districtPolygon: polyByDistrict.get(Number(p.district_id)) ?? null });
    if (!cands.length) {
      noResult++;
      continue;
    }
    withCandidate++;
    for (const c of cands) {
      if (dryRun) {
        console.log(`  [dry] #${p.id} ${p.name}: ${c.tier} ${c.score} ${c.lat},${c.lng} ${c.sourceRef}`);
        continue;
      }
      const [res] = await pool().query<ResultSetHeader>(
        `INSERT INTO location_candidates (project_id, lat, lng, method, score, evidence_json, source_id, source_ref)
         VALUES (?, ?, ?, 'geocoder', ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE score = IF(status = 'pending', VALUES(score), score), evidence_json = IF(status = 'pending', VALUES(evidence_json), evidence_json)`,
        [p.id, c.lat, c.lng, c.score, JSON.stringify({ ...c.evidence, retrievedAt: new Date().toISOString() }), src.id, c.sourceRef],
      );
      if (res.affectedRows === 1) inserted++;
    }
  }
  console.log(`Nominatim requests ${client.requests}, cache hits ${client.cacheHits}`);
  console.log(`Projects with ≥1 candidate: ${withCandidate}; no acceptable result: ${noResult}; new candidates: ${inserted}${dryRun ? " (dry run)" : ""}`);
  if (!dryRun && inserted) {
    await pool().query("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, diff_json) VALUES (NULL, 'enrichment.geocode_run', 'location_candidates', NULL, ?)", [
      JSON.stringify({ projects: projects.length, withCandidate, inserted, requests: client.requests }),
    ]);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
