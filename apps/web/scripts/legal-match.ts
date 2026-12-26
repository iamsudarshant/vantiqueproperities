/**
 * Legal records, step 2: match the crawled lists to every promoter and write litigation + legal_checks.
 * Idempotent (re-run after every crawl); human review decisions are kept. See docs/LEGAL_RECORDS.md.
 *
 *   npm run legal:match                      all IBBI lists with a complete crawl pass
 *   npm run legal:match -- --dry-run         counts only, writes nothing
 *   npm run legal:match -- --source ibbi_claims --developer 123 --developer 456
 *   npm run legal:match -- --allow-partial   also use lists whose crawl has not completed (no "checked" rows written for them)
 */
import { arg, args, flag } from "./pipeline-args";
import { pool } from "../src/lib/db";
import { IBBI_SOURCES, type IbbiSource } from "../src/lib/legal/ibbi-parse";
import { legalCounts, runLegalMatching } from "../src/lib/legal/store";

async function main() {
  const src = arg("--source");
  if (src && !(IBBI_SOURCES as readonly string[]).includes(src)) throw new Error(`--source must be one of ${IBBI_SOURCES.join(", ")}`);
  const devs = args("--developer").map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const t0 = Date.now();
  const r = await runLegalMatching({
    sources: src ? [src as IbbiSource] : undefined,
    developerIds: devs.length ? devs : undefined,
    allowPartial: flag("--allow-partial"),
    dryRun: flag("--dry-run"),
    log: (s) => console.log(`  ${s}`),
  });
  console.log("\nSources:");
  for (const s of r.sources) console.log(`  ${s.code.padEnd(28)} records ${String(s.records).padStart(6)} · complete pass ${s.completedAt ?? "none"} UTC · ${s.used ? "used" : "skipped"}`);
  console.log(`\nPromoters screened: ${r.developers}`);
  console.log(`Records with at least one match: ${r.recordsMatched}`);
  console.log(`Matches: ${r.exact} exact (published) · ${r.review} review candidates (pending)`);
  if (!r.dryRun) {
    console.log(`Rows: ${r.inserted} new · ${r.updated} updated · ${r.keptHumanDecision} kept (human decision) · ${r.removedStale} stale removed`);
    console.log(`Promoters with an accepted automated record: ${r.promotersFlagged}; projects of those promoters: ${r.projectsFlagged}`);
    console.log(`legal_checks rows written: ${r.checksWritten}`);
    const c = await legalCounts();
    console.log(`litigation by status: ${JSON.stringify(c.byStatus)}`);
  }
  console.log(`(${Math.round((Date.now() - t0) / 1000)} s)`);
  await pool().end();
}

main().catch(async (e) => {
  console.error(e);
  await pool().end().catch(() => {});
  process.exit(1);
});
