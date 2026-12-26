/**
 * Re-check robots.txt of every market source (the automated half of the compliance audit in docs/MARKET_DATA.md)
 * and record the check date in source_registry. Terms of use still need a human read: this script prints the terms
 * URL for each site so a reviewer can confirm nothing changed. Access levels are NOT changed automatically.
 *
 *   npm run market:audit
 */
import { pool } from "../src/lib/db";
import { PoliteFetcher } from "../src/lib/enrich/fetcher";
import { MARKET_SOURCES } from "../src/lib/market/sources";

const SAMPLE_PATH: Record<string, string> = {
  housiey: "https://housiey.com/projects/sample-project",
  mpe: "https://www.mumbaipropertyexchange.com/project/sample-project/1",
  magicbricks: "https://www.magicbricks.com/sample-project-pdpid-4d4235303030303030",
  nobroker: "https://www.nobroker.in/project/sample",
  proptiger: "https://www.proptiger.com/project/sample",
  "99acres": "https://www.99acres.com/sample-project-npxid-r1",
  housing: "https://housing.com/in/buy/projects/page/1-sample",
  makaan: "https://www.makaan.com/mumbai/sample-project",
  squareyards: "https://www.squareyards.com/mumbai-residential-property/sample/1/project",
};

async function main() {
  const fetcher = new PoliteFetcher();
  for (const s of MARKET_SOURCES) {
    const sample = SAMPLE_PATH[s.code];
    if (!sample) continue;
    const r = await fetcher.checkRobots(sample);
    const ok = await fetcher.allowed(sample);
    console.log(`${s.name.padEnd(26)} robots: ${ok ? "allows" : "DISALLOWS"} ${new URL(sample).pathname}  (${r.note})`);
    console.log(`${"".padEnd(26)} policy: automated=${s.automated} manual=${s.manual} public=${s.publicDisplay}; terms: ${s.termsUrl ?? "not retrievable"}`);
    if (s.automated && !ok) console.log(`${"".padEnd(26)} !! robots.txt no longer allows project pages: stop automated collection and update source_registry.`);
    if (s.registryCode) await pool().query("UPDATE source_registry SET last_checked_at = UTC_TIMESTAMP() WHERE code = ?", [s.registryCode]);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
