/**
 * Agent C: entity resolution over all promoters (developers rows). See docs/ENTITIES.md.
 *
 *   npm run entities:resolve                 apply (idempotent)
 *   npm run entities:resolve -- --dry-run    compute and report only
 *   npm run entities:resolve -- --json       print the report as JSON
 *   npm run entities:resolve -- --max-address-fanout 10 --max-director-fanout 30
 *
 * Never deletes or merges developers rows; spelling variants and SPVs are linked through developer_groups.
 */
import { createPool } from "../src/lib/pg-compat";
import { runResolution } from "../src/lib/entities/resolve-db";

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const pool = createPool(url, { connectionLimit: 2, statementTimeoutMs: 0 });
  try {
    const t0 = Date.now();
    const report = await runResolution(pool, {
      dryRun: process.argv.includes("--dry-run"),
      maxAddressFanout: arg("--max-address-fanout") ? Number(arg("--max-address-fanout")) : undefined,
      maxDirectorFanout: arg("--max-director-fanout") ? Number(arg("--max-director-fanout")) : undefined,
      log: (s) => console.log(`  ${s}`),
    });
    if (process.argv.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(`\nEntity resolution run #${report.runId}${report.dryRun ? " (dry run, nothing written)" : ""} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    console.log(`  registrations           ${report.registrations}`);
    console.log(`  developer rows          ${report.developers}`);
    console.log(`  unique promoters        ${report.uniquePromoters}  (legal entities after resolution)`);
    console.log(`  groups                  ${report.groups.total}  (legal-entity variants ${report.groups.legal_entity}, builder groups ${report.groups.builder_group}; ${report.groups.developersInGroups} rows)`);
    console.log(`  groups by evidence      ${JSON.stringify(report.groupsByEvidence)}`);
    console.log(`  links by evidence       ${JSON.stringify(report.edgesByEvidence)}`);
    console.log(`  skipped                 ${JSON.stringify(report.skipped)}`);
    console.log(`  groups created/updated/removed  ${report.groupsCreated}/${report.groupsUpdated}/${report.groupsRemoved}; manual members kept ${report.manualGroupMembersKept}`);
    console.log(`  promoter_projects       +${report.promoterProjectsInserted} (stale ${report.promoterProjectsStale})`);
    console.log(`  promoter_type set now   ${report.promoterTypeSetThisRun}; registry not_applicable set ${report.registryNotApplicableSet}`);
    console.log(`  promoter_type counts    ${JSON.stringify(report.promoterTypeCounts)}`);
    console.log("  largest groups:");
    for (const g of report.largestGroups) console.log(`    ${String(g.members).padStart(3)}  ${g.kind.padEnd(13)} ${g.name}  [${g.evidence.slice(0, 4).join(", ")}${g.evidence.length > 4 ? ", …" : ""}]`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
