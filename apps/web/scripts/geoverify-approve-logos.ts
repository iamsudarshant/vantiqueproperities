/**
 * Owner decision 2026-11-17: show developers' official LOGOS taken from their own registered website.
 * Approves for display (Admin → Assets "Approve for display", via approveDisplay) every pending logo whose source
 * page is the home page of an APPROVED registered developer site (developer_sites) — never a logo from any other
 * host. Rights stay 'official_builder' (the existing enum has no separate value); the review note records the
 * basis: nominative / identification use of the developer's own mark, owner approval.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/geoverify-approve-logos.ts [--dry-run]
 */
import type { RowDataPacket } from "../src/lib/pg-compat";
import { approveDisplay } from "../src/lib/assets/admin";
import { pool } from "../src/lib/db";
import { siteHost } from "../src/lib/enrich/fetcher";

const NOTE =
  "Owner approved 2026-11-17: official developer logo from the developer's own registered website, shown for nominative/identification use only (identifies the promoter of a listed project).";

async function main() {
  const dry = process.argv.includes("--dry-run");
  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const [actors] = await pool().query<RowDataPacket[]>(
    `SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ${admins.length ? "AND email IN (?)" : ""} ORDER BY id LIMIT 1`,
    admins.length ? [admins] : [],
  );
  if (!actors[0]) throw new Error("No active admin user.");
  const actor = Number(actors[0].id);
  const [sites] = await pool().query<RowDataPacket[]>("SELECT host FROM developer_sites WHERE status = 'approved'");
  const hosts = new Set(sites.map((s) => String(s.host)));
  const [logos] = await pool().query<RowDataPacket[]>(
    `SELECT m.id, m.source_url, m.source_page_url, m.rights, d.legal_name
       FROM media_assets m LEFT JOIN developers d ON d.id = m.developer_id
      WHERE m.kind = 'logo' AND m.rights = 'official_builder' AND m.review_status = 'pending'`,
  );
  let approved = 0;
  const skipped: string[] = [];
  for (const l of logos) {
    let pageHost = "";
    try {
      pageHost = siteHost(String(l.source_page_url ?? ""));
    } catch {
      /* no page */
    }
    if (!hosts.has(pageHost)) {
      skipped.push(`#${l.id} ${l.legal_name ?? ""}: source page ${l.source_page_url ?? "?"} is not a registered official site`);
      continue;
    }
    if (!dry) await approveDisplay(Number(l.id), NOTE, true, actor);
    approved++;
  }
  console.log(JSON.stringify({ dryRun: dry, pendingLogos: logos.length, approved, skipped }, null, 2));
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
