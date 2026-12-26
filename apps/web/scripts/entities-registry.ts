/**
 * Agent D: corporate registry enrichment, per promoter (not per project). See docs/ENTITIES.md.
 *
 *   npm run entities:registry                 licensed provider for pending company/LLP promoters (default limit 50)
 *   npm run entities:registry -- --limit 500
 *   npm run entities:registry -- --risk-only  recompute developers.risk_flags only
 *
 * The MCA portal is CAPTCHA-gated and is never fetched. Without MCA_PROVIDER_URL / MCA_PROVIDER_KEY the provider
 * reports blocked_auth and this script stops without changing anything; enter data in Admin → Promoters instead.
 * Requests are spaced ≥ 2.5 s apart with jitter (spec rule 5).
 */
import { createPool, type RowDataPacket } from "../src/lib/pg-compat";
import { createLicensedProvider } from "../src/lib/entities/registry";
import { applyRegistryResult, recomputeAllRisk } from "../src/lib/entities/store";

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? null) : null;
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const pool = createPool(url, { connectionLimit: 2, statementTimeoutMs: 0 });
  try {
    if (process.argv.includes("--risk-only")) {
      const r = await recomputeAllRisk(pool);
      console.log(`Risk flags: checked ${r.checked} promoters with registry data, ${r.flagged} flagged.`);
      return;
    }
    const provider = createLicensedProvider();
    if (!provider.enabled()) {
      const r = await provider.lookup({ developerId: 0, legalName: "" });
      console.log(`MCA provider: ${r.status} (${r.errorCode}). ${r.notes}`);
      return;
    }
    const limit = Math.max(1, Number(arg("--limit") ?? 50));
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, legal_name, cin_or_llpin FROM developers
        WHERE promoter_type IN ('company','llp') AND registry_status = 'pending' ORDER BY id LIMIT ?`,
      [limit],
    );
    const tally: Record<string, number> = {};
    for (const d of rows) {
      const result = await provider.lookup({ developerId: Number(d.id), legalName: d.legal_name, cinOrLlpin: d.cin_or_llpin });
      const applied = await applyRegistryResult(pool, Number(d.id), result, null);
      tally[result.status] = (tally[result.status] ?? 0) + 1;
      console.log(`  #${d.id} ${d.legal_name}: ${result.status}${result.errorCode ? ` (${result.errorCode})` : ""}, ${applied.changed.length} changed`);
      if (result.status === "blocked_auth") {
        console.log("Provider rejected the credentials; stopping.");
        break;
      }
    }
    console.log(`Done: ${JSON.stringify(tally)}`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
