/**
 * Address pins via Nominatim (OpenStreetMap geocoder), for pending projects that HAVE an address:
 * projects.address (editor-entered / approved from an official site) or rera_project_details.address_line
 * (registry profile). Never a bulk name search: projects without an address are not queried at all.
 *
 * Reuses src/lib/enrich/geocode.ts: ≤ 1 request/second, generic User-Agent, countrycodes=in, on-disk cache
 * (data/raw/nominatim-geocode/), only results at street level or finer inside the project's district,
 * scores capped at 0.80 (never bulk-approvable). Candidates: method 'geocoder', source 'nominatim'.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/pins-geocode-addresses.ts [--limit=300] [--dry-run] [--refetch]
 *
 * --limit caps network requests per run (default 300, max 1000) to keep the volume low as Nominatim's policy asks.
 */
import path from "node:path";
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../src/lib/db";
import { buildGeocodeQuery, NominatimClient, scoreResults } from "../src/lib/enrich/geocode";
import type { GeoJsonPolygonish } from "../src/lib/geo/osm-match";
import { sourceId } from "../src/lib/pins/context";
import { writeCandidates, type PinCandidate } from "../src/lib/pins/write";
import { needsPinSql } from "../src/lib/area-pin";

const CACHE = path.resolve(__dirname, "..", "..", "..", "data", "raw", "nominatim-geocode");

function arg(name: string): string | undefined {
  return process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function main() {
  const limit = Math.max(1, Math.min(1000, Number(arg("limit") ?? 300)));
  const dryRun = process.argv.includes("--dry-run");
  const refetch = process.argv.includes("--refetch");
  const src = await sourceId("nominatim");

  const [[counts]] = await pool().query<RowDataPacket[]>(
    `SELECT COUNT(*) total,
            SUM(p.address IS NOT NULL AND TRIM(p.address) <> '') with_project_address,
            SUM(d.address_line IS NOT NULL AND TRIM(d.address_line) <> '') with_rera_address,
            SUM(p.derived_status IN ('ongoing','ongoing_extended') AND (TRIM(COALESCE(p.address,'')) <> '' OR TRIM(COALESCE(d.address_line,'')) <> '')) active_with_address
       FROM projects p LEFT JOIN rera_project_details d ON d.rera_id = p.seed_rera_id
      WHERE ${needsPinSql()}`,
  );
  console.log(
    `Pending projects: ${counts.total}; with projects.address: ${Number(counts.with_project_address ?? 0)}; ` +
      `with rera_project_details.address_line: ${Number(counts.with_rera_address ?? 0)}; ongoing/extended with any address: ${Number(counts.active_with_address ?? 0)}`,
  );

  const [districts] = await pool().query<RowDataPacket[]>(
    "SELECT b.area_id, b.boundary g FROM geo_boundaries b JOIN geo_areas a ON a.id = b.area_id WHERE a.level = 'district'",
  );
  const polyByDistrict = new Map<number, GeoJsonPolygonish>(districts.map((d) => [Number(d.area_id), JSON.parse(String(d.g))]));

  // Active projects first; skip projects that already have a pending Nominatim candidate.
  const [projects] = await pool().query<RowDataPacket[]>(
    `SELECT p.id, p.name, p.pincode, p.district_id,
            COALESCE(NULLIF(TRIM(p.address), ''), NULLIF(TRIM(d.address_line), '')) address,
            IF(NULLIF(TRIM(p.address), '') IS NULL, 'rera_project_details.address_line', 'projects.address') address_field
       FROM projects p LEFT JOIN rera_project_details d ON d.rera_id = p.seed_rera_id
      WHERE ${needsPinSql()} AND p.district_id IS NOT NULL
        AND COALESCE(NULLIF(TRIM(p.address), ''), NULLIF(TRIM(d.address_line), '')) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM location_candidates c WHERE c.project_id = p.id AND c.source_id = ? AND c.status = 'pending')
      ORDER BY p.derived_status IN ('ongoing','ongoing_extended') DESC, p.id`,
    [src],
  );
  console.log(`${projects.length} project(s) to geocode (at most ${limit} network requests this run)`);

  const client = new NominatimClient(CACHE);
  const cands: PinCandidate[] = [];
  let withCandidate = 0, noResult = 0, processed = 0;
  for (const p of projects) {
    if (client.requests >= limit) break;
    const query = buildGeocodeQuery(String(p.address), p.pincode);
    let results;
    try {
      results = await client.search(query, { refetch });
    } catch (e) {
      console.error(`Stopping: ${e instanceof Error ? e.message : e}`);
      process.exitCode = 1;
      break;
    }
    processed++;
    const scored = scoreResults(results, { query, pincode: p.pincode, districtPolygon: polyByDistrict.get(Number(p.district_id)) ?? null });
    if (!scored.length) {
      noResult++;
      continue;
    }
    withCandidate++;
    for (const c of scored) {
      cands.push({ projectId: Number(p.id), lat: c.lat, lng: c.lng, score: c.score, sourceRef: c.sourceRef, evidence: { ...c.evidence, addressField: p.address_field } });
    }
  }
  const st = await writeCandidates(cands, { method: "geocoder", sourceId: src, dryRun });
  console.log("\n=== Summary ===");
  console.log(
    JSON.stringify({ candidatesProjects: projects.length, processed, withCandidate, noUsableResult: noResult, requests: client.requests, cacheHits: client.cacheHits, dryRun, ...st }, null, 2),
  );
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
