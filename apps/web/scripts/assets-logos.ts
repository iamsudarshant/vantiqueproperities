/**
 * Builder logos (Agent G) from every APPROVED official developer website (Admin → Enrichment).
 * Stores candidates as official_builder, NOT displayed until an editor approves them in Admin → Assets.
 *
 *   npm run assets:logos                  all approved sites
 *   npm run assets:logos -- --site 3      one site
 *   npm run assets:logos -- --max 6       try up to 6 logo images per site (default 4)
 *
 * Politeness: generic User-Agent; robots.txt honoured for the page AND every image URL; ≥ 5 s between requests
 * to a host (or its Crawl-delay); 15 s timeout; 10 MB per image; listing portals never requested.
 */
import type { RowDataPacket } from "../src/lib/pg-compat";
import { AssetFetcher } from "../src/lib/assets/download";
import { runLogoForSite } from "../src/lib/assets/run-logos";
import { pool } from "../src/lib/db";

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const siteArg = arg("--site");
  const max = Number(arg("--max") ?? 4);
  const [sites] = await pool().query<RowDataPacket[]>(
    `SELECT id, label, url FROM developer_sites WHERE status = 'approved' ${siteArg ? "AND id = ?" : ""} ORDER BY id`,
    siteArg ? [Number(siteArg)] : [],
  );
  if (!sites.length) {
    console.log("No approved developer sites. Add official sites in Admin → Enrichment first. Nothing fetched.");
    return;
  }
  const fetcher = new AssetFetcher();
  const totals = { done: 0, not_found: 0, failed: 0, assigned: 0 };
  for (const s of sites) {
    console.log(`\n# ${s.label} — ${s.url}`);
    try {
      const r = await runLogoForSite(Number(s.id), { actorId: null, maxDownloads: max, fetcher });
      totals[r.status]++;
      console.log(`  ${r.status}: ${r.reason}`);
      console.log(`  candidates ${r.candidates}, downloaded ${r.downloaded}${r.mediaId ? `, asset #${r.mediaId}` : ""}`);
      for (const d of r.developers) {
        if (d.assigned) totals.assigned++;
        console.log(`  developer ${d.id}: ${d.assigned ? "assigned" : "not assigned"} (${d.note})`);
      }
    } catch (e) {
      totals.failed++;
      console.error(`  failed: ${e instanceof Error ? e.message : e}`);
      process.exitCode = 1;
    }
  }
  console.log(`\nSites: ${sites.length} · done ${totals.done} · not found ${totals.not_found} · failed ${totals.failed} · promoters assigned ${totals.assigned} · requests ${fetcher.requests}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
