/**
 * Collect market facts (price, configurations + carpet areas, possession) from the portals whose robots.txt AND
 * terms permit automated access (audit 2026-11-17, docs/MARKET_DATA.md): Housiey and Mumbai Property Exchange.
 * Rows are stored as portal_claim; public per lib/market/sources.ts (Housiey, MPE). MPE also queues pins, fills empty
 * project fields and lists projects with unregistered RERA numbers (lib/market/listing-extra.ts).
 *
 *   npm run market:collect -- --source housiey --max-pages 100
 *   npm run market:collect -- --source mpe --max-pages 200 --offset 400
 *   npm run market:collect -- --source housiey --url https://housiey.com/projects/kanakia-beverly-heights
 *   npm run market:collect -- --source mpe --dry-run          (fetch + extract + match, write nothing)
 *   npm run market:collect -- --source mpe --refetch          (ignore the 14-day page cache)
 *   npm run market:collect -- --source mpe --cache-only       (cached pages only, e.g. after npm run mpe:archive; no page requests)
 *   npm run market:collect -- --source mpe --newest-first     (MPE lists legacy pre-RERA pages first)
 *   npm run market:collect -- --source mpe --newest-first --max-pages 40 --delay-s 45 --stop-on-first-refusal   (rate-limited site)
 *
 * Politeness: generic User-Agent, robots.txt for every URL and redirect, ≥ 5 s per host, cache in data/raw/market/.
 */
import { pool } from "../src/lib/db";
import type { AutomatedSource } from "../src/lib/market/adapters";
import { collect } from "../src/lib/market/collect";

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const source = arg("--source") as AutomatedSource | null;
  if (source !== "housiey" && source !== "mpe") {
    throw new Error("--source housiey|mpe is required (the only portals cleared for automated collection; see docs/MARKET_DATA.md).");
  }
  const maxPages = Math.max(1, Math.min(Number(arg("--max-pages") ?? 50), 10000));
  const offset = Math.max(0, Number(arg("--offset") ?? 0));
  const urls = process.argv.flatMap((a, i) => (process.argv[i - 1] === "--url" ? [a] : []));
  const started = Date.now();
  const r = await collect({
    source, maxPages, offset, urls, refetch: process.argv.includes("--refetch"), cacheOnly: process.argv.includes("--cache-only"), newestFirst: process.argv.includes("--newest-first"),
    minPageDelayMs: Math.max(0, Number(arg("--delay-s") ?? 0)) * 1000, maxRefusals: process.argv.includes("--stop-on-first-refusal") ? 1 : 3, dryRun: process.argv.includes("--dry-run"),
    log: (l) => console.log(l),
  });
  console.log(`\n# ${source}${process.argv.includes("--dry-run") ? " (dry run)" : ""} — ${Math.round((Date.now() - started) / 1000)} s`);
  console.log(`  project URLs in sitemap ${r.urlsInSitemap}; pages processed ${r.pages} (fetched ${r.fetched}, from cache ${r.fromCache}, failed ${r.failed})`);
  console.log(`  matched ${r.matched} (RERA on page ${r.matchedByRera}, name+locality+developer ${r.matchedByName}); unmatched ${r.unmatched}; not a project ${r.notProject}; no facts ${r.noFacts}`);
  console.log(`  matched with price ${r.withPrice}, with carpet configurations ${r.withConfigs}; stored ${r.stored}; stopped by ${r.stoppedBy}`);
  if (source === "mpe") console.log(`  pins queued ${r.pinsAdded}; empty project fields filled ${r.fieldsFilled}; new projects for review ${r.newProjects}`);
  if (Object.keys(r.skipReasons).length) {
    console.log("  skip reasons:");
    for (const [k, v] of Object.entries(r.skipReasons).sort((a, b) => b[1] - a[1])) console.log(`    ${v} × ${k}`);
  }
  if (r.stoppedBy !== "done") process.exitCode = 2;
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
