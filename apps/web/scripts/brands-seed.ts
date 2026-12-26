/**
 * Owner-approved brand-linking seed (2026-11-17). Links only the "clear" suggestion members (see
 * src/lib/entities/brands.ts); everything else stays a suggestion in Admin → Promoters → Brands.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/brands-seed.ts            dry run (default)
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/brands-seed.ts --apply    write links
 *
 * Idempotent: promoters already in the brand's group are skipped. Every link is audit-logged and reversible.
 */
import { createPool } from "../src/lib/pg-compat";
import { seedPlan } from "../src/lib/entities/brands";
import { ensureBrandGroup, linkPromoter, openSuggestions } from "../src/lib/entities/brands-db";

const EVIDENCE_PREFIX = "owner approved brand-linking 2026-11-17; name evidence: ";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const apply = process.argv.includes("--apply");
  const pool = createPool(url, { connectionLimit: 2, statementTimeoutMs: 0 });
  try {
    const suggestions = await openSuggestions(pool);
    const plan = seedPlan(suggestions);
    const byBrand = new Map<string, typeof plan>();
    for (const p of plan) byBrand.set(p.token, [...(byBrand.get(p.token) ?? []), p]);
    console.log(`${apply ? "Applying" : "Dry run"}: ${plan.length} promoter link(s) across ${byBrand.size} brand(s).`);
    for (const [token, list] of [...byBrand].sort((a, b) => a[0].localeCompare(b[0]))) {
      console.log(`\n${token}`);
      for (const p of list) console.log(`  #${p.developerId} ${p.legalName}  —  ${p.evidence}`);
    }
    if (!apply) return;
    let linked = 0;
    for (const [token, list] of byBrand) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const groupId = await ensureBrandGroup(conn, list[0].brandName, token, null);
        for (const p of list) {
          const ids = await linkPromoter(conn, groupId, {
            developerId: p.developerId, evidence: `${EVIDENCE_PREFIX}${p.evidence}`.slice(0, 1000), confidence: 0.8, method: "seed", userId: null,
          });
          linked += ids.length;
        }
        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }
    }
    const remaining = await openSuggestions(pool);
    console.log(`\nLinked ${linked} promoter row(s). Open suggestions remaining: ${remaining.length} (${remaining.reduce((n, s) => n + s.members.length, 0)} promoter entries).`);
  } finally {
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
