/**
 * Crawl every APPROVED official developer website (Admin → Enrichment) politely and queue matched facts
 * in fact_candidates for editor review. Publishes nothing.
 *
 *   npm run enrich:sites                     all approved sites (≤ 30 pages each)
 *   npm run enrich:sites -- --site 3         one site
 *   npm run enrich:sites -- --max-pages 10   smaller crawl
 *   npm run enrich:sites -- --robots-only    only (re)check robots.txt
 *
 * Politeness: generic User-Agent, robots.txt honoured (Allow/Disallow + Crawl-delay), ≥ 5 s per host,
 * 15 s timeout, 2 MB max page, HTML only, same-site project-looking paths only.
 */
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { crawlSiteById } from "../src/lib/enrich/crawl";
import { checkSiteRobots } from "../src/lib/enrich/sites";

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const siteArg = arg("--site");
  const maxPages = Number(arg("--max-pages") ?? 30);
  const robotsOnly = process.argv.includes("--robots-only");
  const [sites] = await pool().query<RowDataPacket[]>(
    `SELECT id, label, url FROM developer_sites WHERE status = 'approved' ${siteArg ? "AND id = ?" : ""} ORDER BY id`,
    siteArg ? [Number(siteArg)] : [],
  );
  if (!sites.length) {
    console.log("No approved developer sites. Add official sites in Admin → Enrichment first.");
    return;
  }
  for (const s of sites) {
    console.log(`\n# ${s.label} — ${s.url}`);
    try {
      if (robotsOnly) {
        const r = await checkSiteRobots(Number(s.id), null);
        console.log(`  robots: ${r.allowed ? "allowed" : "DISALLOWED"} — ${r.note}`);
        continue;
      }
      const r = await crawlSiteById(Number(s.id), { maxPages, actorId: null });
      console.log(`  robots: ${r.report.robots.allowed ? "allowed" : "DISALLOWED"} — ${r.report.robots.note}`);
      console.log(`  pages fetched ${r.report.pagesFetched} (requests ${r.report.requests}, stopped by ${r.report.stoppedBy})`);
      console.log(`  pages matched ${r.pagesMatched}, unmatched ${r.pagesUnmatched}; new fact candidates ${r.candidatesNew} (seen ${r.candidatesSeen})`);
    } catch (e) {
      console.error(`  failed: ${e instanceof Error ? e.message : e}`);
      process.exitCode = 1;
    }
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
