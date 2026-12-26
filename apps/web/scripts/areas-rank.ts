/**
 * Recomputes projects.area_rank (migration 028) for the area-first explore list:
 * 1 Malad, 2 Kandivali, 3 Goregaon, 4 Jogeshwari, 5 Andheri, 6 Borivali, 99 elsewhere (rules: src/lib/area-rank.ts).
 *
 *   npm run areas:rank              every project
 *   npm run areas:rank -- --missing only rows that are still NULL (the list also fills these on demand)
 * Run it after bulk changes to rera_project_details (npm run dd:import) or to project names / addresses.
 */
import { pool } from "../src/lib/db";
import { refreshAreaRanks } from "../src/lib/area-rank-db";

async function main() {
  const n = await refreshAreaRanks({ onlyMissing: process.argv.includes("--missing") });
  console.log(`area_rank updated on ${n} project(s).`);
  await pool().end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
