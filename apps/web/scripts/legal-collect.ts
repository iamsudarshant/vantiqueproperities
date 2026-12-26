/**
 * Legal records, step 1: crawl the public IBBI lists into legal_source_records (resumable). See docs/LEGAL_RECORDS.md.
 *
 *   npm run legal:collect                                   all three IBBI lists (skips a list completed < 7 days ago)
 *   npm run legal:collect -- --source ibbi_claims           one list
 *   npm run legal:collect -- --fresh                        start a new pass even if recent
 *   npm run legal:collect -- --max-minutes 20 --max-pages 50
 *
 * ≥ 3 s between requests to ibbi.gov.in, robots.txt honoured, generic User-Agent. Interrupt at any time; the next run
 * resumes at the saved page.
 */
import { arg, flag } from "./pipeline-args";
import { collectSource } from "../src/lib/legal/collect";
import { IBBI_SOURCES, type IbbiSource } from "../src/lib/legal/ibbi-parse";
import { pool } from "../src/lib/db";

async function main() {
  const only = arg("--source");
  if (only && !(IBBI_SOURCES as readonly string[]).includes(only)) throw new Error(`--source must be one of ${IBBI_SOURCES.join(", ")}`);
  const sources = (only ? [only] : IBBI_SOURCES) as IbbiSource[];
  const maxMinutes = arg("--max-minutes") ? Number(arg("--max-minutes")) : undefined;
  const maxPages = arg("--max-pages") ? Number(arg("--max-pages")) : undefined;
  let exit = 0;
  for (const s of sources) {
    const t0 = Date.now();
    const r = await collectSource(s, { fresh: flag("--fresh"), maxMinutes, maxPages, log: (m) => console.log(`  ${m}`) });
    console.log(`${s}: ${r.status} · fetched ${r.pagesFetched} page(s), cache ${r.pagesFromCache} · ${r.records} records · next page ${r.nextPage}/${r.totalPages ?? "?"} · ${Math.round((Date.now() - t0) / 1000)} s`);
    if (Object.keys(r.skipped).length) console.log(`  skipped rows: ${JSON.stringify(r.skipped)}`);
    if (r.note) console.log(`  ${r.note}`);
    if (r.status === "blocked" || r.status === "failed") exit = 1;
  }
  await pool().end();
  process.exit(exit);
}

main().catch(async (e) => {
  console.error(e);
  await pool().end().catch(() => {});
  process.exit(1);
});
