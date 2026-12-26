/**
 * Seed the pilot reference values for P51800046272 (Sushanku Avenue 36) from
 * prompt/rera_enrichment_multi_agent_prompt.md → "Reference check for P51800046272".
 *
 *   npm run rera:seed-reference
 *
 * Idempotent. Writes rera_project_details / rera_buildings / rera_parking / promoter_projects / an index-only document row,
 * each with field_provenance (owner-supplied reference, manual, 0.95), record_history and audit_log, and proposes the
 * lat/long as a location_candidates row (method 'admin', score 0.95) for Admin → Location review.
 * projects.lat/lng are NOT written.
 */
import { pool, query } from "../src/lib/db";
import { getReraProfile } from "../src/lib/rera-profile/core";
import { PILOT_RERA_ID, seedPilotReference } from "../src/lib/rera-profile/reference";

async function main() {
  const r = await seedPilotReference();
  const fmt = (s: { inserted: number; updated: number; deleted: number; unchanged: number; conflicts: number; warnings: string[] }) =>
    `inserted ${s.inserted}, updated ${s.updated}, unchanged ${s.unchanged}, conflicts ${s.conflicts}${s.warnings.length ? `\n    - ${s.warnings.join("\n    - ")}` : ""}`;
  console.log(`Seeded ${PILOT_RERA_ID}`);
  console.log(`  details:   ${fmt(r.details)}`);
  console.log(`  buildings: ${fmt(r.buildings)}`);
  console.log(`  parking:   ${fmt(r.parking)}`);
  console.log(`  promoter:  developer #${r.promoter.developerId ?? "none"} ${r.promoter.linked ? "linked" : "NOT linked (name mismatch; see conflict_log)"}`);
  console.log(`  document:  #${r.document.id} ${r.document.created ? "indexed" : "already indexed"}`);

  const p = await getReraProfile(PILOT_RERA_ID);
  const d = p?.details ?? {};
  console.log("\nStored values:");
  console.table({
    land_area_sqm: d.land_area_sqm, sanctioned_builtup_sqm: d.sanctioned_builtup_sqm, cts_survey_no: d.cts_survey_no, latitude: d.latitude, longitude: d.longitude,
    litigation_declared: d.litigation_declared, has_financial_encumbrance: d.has_financial_encumbrance, original_completion: d.original_completion,
    revised_completion: d.revised_completion,
  });
  console.table(p?.buildings.map((b) => ({ name: b.building_name, sanctioned: b.sanctioned_floors, habitable: b.habitable_floors, res: b.residential_units, nonres: b.non_residential_units, total: b.total_units, cc: b.cc_issued_upto })));
  console.table(p?.parking.map((x) => ({ type: x.parking_type, four_wheeler: x.four_wheeler, total: x.total })));
  const [lc] = await query<{ id: number; lat: string; lng: string; score: string; status: string }>(
    "SELECT id, lat, lng, score, status FROM location_candidates WHERE project_id = ? AND source_ref = 'MahaRERA page (owner-supplied reference)'",
    [p?.registration.project_id ?? 0],
  );
  console.log(lc ? `Location candidate #${lc.id}: ${lc.lat}, ${lc.lng} (score ${lc.score}, ${lc.status})` : "No location candidate (project not linked?)");
  const [proj] = await query<{ location_status: string; lat: string | null }>("SELECT location_status, lat FROM projects WHERE id = ?", [p?.registration.project_id ?? 0]);
  console.log(`projects.location_status = ${proj?.location_status}, projects.lat = ${proj?.lat ?? "NULL"} (unchanged by this seed)`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
