/**
 * One-off (2026-12-16): apply the developer-site refresh under the owner's standing decisions before the APK build.
 *  - fact candidates still pending → approveFact (official developer sites, indicative; owner: "don't wait for review"),
 *  - developer images / floor plans (official_builder, pending) → approved for display under the owner's photo
 *    permission attestation (2026-11-17); the 5 importer floor plans go through Admin → Media sources' approve,
 *  - logos are NOT approved here (brand-merge caution: one logo was assigned to 6 promoters).
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/approve-refresh-2026-12-16.ts [--dry-run]
 */
import { query, pool } from "@/lib/db";
import { approveFact } from "@/lib/enrich/facts";
import { approveDisplay } from "@/lib/assets/admin";
import { approveCandidate as approveSource } from "@/lib/media-sources/admin";
import { adminEmails } from "@/lib/env";

const DRY = process.argv.includes("--dry-run");
const NOTE = "Owner attestation 2026-11-17: Vantique holds permission to republish developer project photos and plans from official developer websites. Applied in the 2026-12-16 pre-APK refresh.";

async function main() {
  const emails = [...adminEmails()];
  const [admin] = await query<{ id: number }>(`SELECT id FROM users WHERE email IN (${emails.map(() => "?").join(",")}) AND role = 'admin' ORDER BY id LIMIT 1`, emails);
  if (!admin) throw new Error("No ADMIN_EMAILS admin account.");
  const facts = await query<{ id: number }>("SELECT id FROM fact_candidates WHERE status = 'pending' ORDER BY id");
  const sources = await query<{ id: number; media_id: number }>("SELECT id, media_id FROM media_source_candidates WHERE status = 'pending' AND media_id IS NOT NULL AND id > 494 ORDER BY id");
  const viaSource = new Set(sources.map((s) => Number(s.media_id)));
  const assets = (await query<{ id: number }>(
    "SELECT id FROM media_assets WHERE id > 312 AND review_status = 'pending' AND rights = 'official_builder' AND kind <> 'logo' AND asset_type <> 'logo' ORDER BY id",
  )).filter((a) => !viaSource.has(Number(a.id)));
  console.log(`facts ${facts.length}, assets ${assets.length}, media-source candidates ${sources.length}${DRY ? " (dry run)" : ""}`);
  if (DRY) return;
  const out = { facts: 0, assets: 0, sources: 0, errors: [] as string[] };
  for (const f of facts) {
    try { await approveFact(Number(f.id), admin.id); out.facts++; } catch (e) { out.errors.push(`fact ${f.id}: ${(e as Error).message}`); }
  }
  for (const a of assets) {
    try { await approveDisplay(Number(a.id), NOTE, true, admin.id); out.assets++; } catch (e) { out.errors.push(`asset ${a.id}: ${(e as Error).message}`); }
  }
  for (const s of sources) {
    try { await approveSource(Number(s.id), NOTE, true, admin.id); out.sources++; } catch (e) { out.errors.push(`source ${s.id}: ${(e as Error).message}`); }
  }
  console.log(JSON.stringify(out, null, 2));
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => pool().end());
