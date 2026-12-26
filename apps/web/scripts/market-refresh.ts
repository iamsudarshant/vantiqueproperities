/**
 * Recompute the best PUBLIC price of every project that has one (project_public_price, used by the map card):
 * verified > developer-published > cited staff/manual entries. Run after approving developer-site price facts in
 * Admin → Enrichment or adding configurations in Admin → Projects (manual market entries refresh themselves).
 *
 *   npm run market:refresh
 */
import { pool } from "../src/lib/db";
import { refreshAllPublicPrices } from "../src/lib/market/store";

refreshAllPublicPrices()
  .then((r) => {
    console.log(`Projects checked ${r.projects}; with a public price ${r.priced}.`);
    for (const [k, v] of Object.entries(r.byBasis)) console.log(`  ${k}: ${v}`);
  })
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
