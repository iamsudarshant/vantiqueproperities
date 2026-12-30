/**
 * Pin coverage report for the review queue (read-only): candidates by source and score band, distinct
 * projects, ongoing/extended coverage, candidates ready for bulk approval (same rule as Admin → Location
 * review: score ≥ 0.85, exactly one pending candidate, project location pending), candidates ready for
 * auto-approval (same rule at ≥ 0.70, see docs/PINS.md), plus a random spot-check of candidates in the
 * ≥ --min band (pending or already approved) against the registered taluka and pincode.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/pins-report.ts [--spot=10] [--seed=1] [--min=0.70]
 */
import type { RowDataPacket } from "mysql2/promise";
import { pool } from "../src/lib/db";
import { pointInPolygon, type GeoJsonPolygonish } from "../src/lib/geo/osm-match";
import { needsPinSql } from "../src/lib/area-pin";

function arg(name: string): string | undefined {
  return process.argv.find((x) => x.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function main() {
  const spot = Number(arg("spot") ?? 10);
  const seed = Number(arg("seed") ?? 1);
  const min = Number(arg("min") ?? 0.7);
  const q = async (sql: string, params: unknown[] = []) => (await pool().query<RowDataPacket[]>(sql, params))[0];

  const bySource = await q(
    `SELECT s.code source, c.method, c.status,
            SUM(c.score >= 0.85) high, SUM(c.score >= 0.70 AND c.score < 0.85) medium, SUM(c.score < 0.70) low,
            COUNT(*) total, COUNT(DISTINCT c.project_id) projects
       FROM location_candidates c JOIN sources s ON s.id = c.source_id
      GROUP BY s.code, c.method, c.status ORDER BY s.code, c.status`,
  );
  console.log("Candidates by source / method / status / score band:");
  console.table(bySource.map((r) => ({ ...r, high: Number(r.high), medium: Number(r.medium), low: Number(r.low), total: Number(r.total), projects: Number(r.projects) })));

  const [cov] = await q(
    `SELECT COUNT(DISTINCT c.project_id) projects,
            COUNT(DISTINCT IF(p.derived_status IN ('ongoing','ongoing_extended'), c.project_id, NULL)) active_projects,
            COUNT(DISTINCT IF(c.score >= 0.85, c.project_id, NULL)) projects_with_high
       FROM location_candidates c JOIN projects p ON p.id = c.project_id WHERE c.status = 'pending'`,
  );
  const [act] = await q("SELECT COUNT(*) n FROM projects WHERE derived_status IN ('ongoing','ongoing_extended')");
  const ready = (m: number) =>
    q(
      `SELECT c.id, c.project_id, p.derived_status FROM location_candidates c JOIN projects p ON p.id = c.project_id
        WHERE c.status = 'pending' AND c.score >= ? AND ${needsPinSql()}
          AND (SELECT COUNT(*) FROM location_candidates c2 WHERE c2.project_id = c.project_id AND c2.status = 'pending') = 1`,
      [m],
    );
  const bulk = await ready(0.85);
  const auto = await ready(0.7);
  const isActive = (r: RowDataPacket) => r.derived_status === "ongoing" || r.derived_status === "ongoing_extended";
  const [band] = await q(
    `SELECT SUM(c.score >= 0.70) ge70, SUM(c.score >= 0.70 AND c.status = 'approved') ge70_approved,
            COUNT(DISTINCT IF(c.status = 'approved', c.project_id, NULL)) approved_projects
       FROM location_candidates c`,
  );
  console.log(
    JSON.stringify(
      {
        distinctProjectsWithPendingCandidate: Number(cov.projects),
        ongoingOrExtendedCovered: `${Number(cov.active_projects)} of ${Number(act.n)}`,
        projectsWithAHighCandidate: Number(cov.projects_with_high),
        readyForBulkApproval: bulk.length,
        readyForBulkApprovalOngoingOrExtended: bulk.filter(isActive).length,
        candidatesScoreGe070AllStatuses: Number(band.ge70 ?? 0),
        candidatesScoreGe070AlreadyApproved: Number(band.ge70_approved ?? 0),
        projectsWithAnApprovedCandidate: Number(band.approved_projects ?? 0),
        readyForAutoApprovalGe070: auto.length,
        readyForAutoApprovalGe070OngoingOrExtended: auto.filter(isActive).length,
      },
      null,
      2,
    ),
  );

  if (spot > 0) {
    const talukas = await q(
      "SELECT a.id, a.name, b.boundary g FROM geo_boundaries b JOIN geo_areas a ON a.id = b.area_id WHERE a.level = 'taluka'",
    );
    const polys = talukas.map((t) => ({ id: Number(t.id), name: String(t.name), g: JSON.parse(String(t.g)) as GeoJsonPolygonish }));
    const rows = await q(
      `SELECT c.id, c.lat, c.lng, c.score, c.status, c.source_ref, c.evidence_json, p.id pid, p.name, p.pincode, p.derived_status, t.name taluka
         FROM location_candidates c JOIN projects p ON p.id = c.project_id LEFT JOIN geo_areas t ON t.id = p.taluka_id
        WHERE c.score >= ? AND c.status IN ('pending','approved') ORDER BY RAND(?) LIMIT ?`,
      [min, seed, spot],
    );
    console.log(`\nSpot-check: ${rows.length} random candidates with score >= ${min} (pending or approved; seed ${seed})`);
    for (const r of rows) {
      const lat = Number(r.lat), lng = Number(r.lng);
      const ev = JSON.parse(String(r.evidence_json ?? "{}"));
      const inTaluka = polys.find((p) => pointInPolygon(lng, lat, p.g))?.name ?? "(no taluka polygon)";
      console.log(
        `- #${r.pid} "${r.name}" [${r.derived_status}] taluka=${r.taluka ?? "?"} pin=${r.pincode ?? "?"}\n` +
          `    → "${ev.osmName}" ${lat},${lng} score ${Number(r.score).toFixed(2)} [${r.status}] ${r.source_ref}\n` +
          `    point lies in taluka: ${inTaluka}; postcode=${ev.postcodeMatch}; nearbyPostcode=${JSON.stringify(ev.nearbyPostcode ?? null)}; developer=${ev.developerMatch} ${JSON.stringify(ev.developerTags ?? [])}; sites=${ev.candidatesForKey}; registryPincodes=${ev.registryPincodesForKey}`,
      );
    }
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
