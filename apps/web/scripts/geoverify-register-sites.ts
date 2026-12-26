/**
 * Register the owner-confirmed official developer domains (SEED_SITES, confirmed 2026-11-17) in the enrichment
 * registry (developer_sites + developer_site_entities) through the existing enrichment functions (addSite,
 * linkDeveloper, checkSiteRobots), so `npm run enrich:sites` and `npm run assets:logos` can use them.
 *
 * Promoters linked to a site:
 *  1. evidence-based: every promoter whose MahaRERA registration ID appears on the site's OWN pages (the geoverify
 *     crawl cache, data/raw/geoverify/sites/<host>/) — the site markets that project;
 *  2. brand entities: the exact promoter rows below, whose legal name carries the brand (no fuzzy matching).
 * Ambiguous names (another company may share the word) are NOT linked; they are printed for a human.
 *
 *   npx tsx --conditions=react-server --env-file=.env.local scripts/geoverify-register-sites.ts [--dry-run]
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { RowDataPacket } from "../src/lib/pg-compat";
import { pool } from "../src/lib/db";
import { siteHost } from "../src/lib/enrich/fetcher";
import { addSite, checkSiteRobots, linkDeveloper } from "../src/lib/enrich/sites";
import { SITE_CACHE_DIR } from "../src/lib/geoverify/paths";
import { SEED_SITES } from "../src/lib/geoverify/sites";

/** host → developer ids whose legal name is unambiguously the brand (checked by hand against `developers`). */
const BRAND_ENTITIES: Record<string, number[]> = {
  "lodhagroup.com": [1438, 18, 15, 115],
  "godrejproperties.com": [2413, 5594, 7977, 1950, 14, 5422, 10628, 3996, 3944, 7507, 13558],
  "rahejauniversal.com": [1601],
  "lntrealty.com": [4145, 2620, 2619, 7490, 1676, 4429],
  "raymondrealty.in": [2510, 1610],
  "sunteckindia.com": [4027, 2936, 3206, 11975, 2303],
  "runwal.com": [1847, 107, 2680, 4854, 85, 4315, 8165, 3918, 5524],
  "puranikbuilders.com": [50, 34, 13964],
  "jpinfra.com": [334, 1665, 2279],
  "mahindralifespaces.com": [2438, 1858],
  "providenthousing.com": [2018],
  "krahejacorp.com": [5753],
  "hiranandani.com": [51],
  "kalpataru.com": [3953, 327, 4366, 40, 3966, 12795, 8005, 5590, 13488, 3934, 4052, 13401],
  "rustomjee.com": [3530, 5188, 4037],
  "oberoirealty.com": [2946, 4205],
  "piramalrealty.com": [4598, 249],
  "birlaestates.com": [1600, 8129],
  "adanirealty.com": [4028, 7544],
  "kanakia.com": [3906, 10164, 5426, 13510],
  "hubtown.co.in": [25],
  "marathon.in": [421, 5059, 7884, 49],
  "dostirealty.com": [568, 984, 13853],
  "thewadhwagroup.com": [9018, 7809, 7116],
  "arihantsuperstructures.com": [388],
  "tatarealty.in": [21],
  "ajmera.com": [3964, 5730, 6387, 12522, 6151, 6888],
  "koltepatil.com": [4410, 3527],
  "prestigeconstructions.com": [5964, 7660, 4510, 8092],
  "shethcreators.com": [5503, 5366],
  "paradisegroup.co.in": [],
  "shapoorjirealty.com": [],
};

/** Deliberately NOT linked: a different company may share the name. */
const UNSURE: Record<string, string> = {
  "godrejproperties.com": "Godrej & Boyce Mfg. Co. Ltd. (5298, 6929): land-owner company, not Godrej Properties",
  "lodhagroup.com": "LODHA BUILDERS AND DEVELOPERS (11057): partnership, possibly unrelated",
  "kalpataru.com": "KALPATARU ENTERPRISES (498), KALPATARU VENTURES (12092): partnerships, possibly unrelated",
  "krahejacorp.com": "K RAHEJA PRIVATE LIMITED (7382): may be a different Raheja group company",
  "rustomjee.com": "Keystone Infrastructure (11526), Keystone Lifespaces (69), KEYSTONE CREATION (3073): may be unrelated 'Keystone' firms",
  "thewadhwagroup.com": "Wadhwa & Associates (5721, 5629), WADHWA BUILDCON LLP (188), Wadhwa Realty (3994), Wadhwa Residency (3912): different Wadhwa groups exist",
  "ajmera.com": "AJMERA DEVELOPERS (11116): partnership, possibly unrelated",
  "shethcreators.com": "Sheth Developers Pvt Ltd (54) and other 'Sheth' firms: several unrelated Sheth developers",
  "paradisegroup.co.in": "no brand entity linked by name: many unrelated 'Paradise' firms (only RERA-evidence entities linked)",
  "shapoorjirealty.com": "no promoter row carries the Shapoorji name; site unreachable (no DNS), nothing linked",
  "piramalrealty.com": "Piramal Sunteck Realty Pvt. Ltd. (1028): JV, not linked to either brand",
  "dostirealty.com": "Dosti Construction (3259), DOSTI BUILDER AND DEVELOPERS (9916): possibly unrelated",
  "prestigeconstructions.com": "PRESTIGE DEVELOPERS (654), PRESTIGE REALITY (9676): likely unrelated local firms",
  "tatarealty.in": "Tata Housing vs Tata Realty brand split: only TATA HOUSING DEVELOPMENT COMPANY linked by name",
};

async function main() {
  const dry = process.argv.includes("--dry-run");
  const admins = (process.env.ADMIN_EMAILS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  const [actors] = await pool().query<RowDataPacket[]>(
    `SELECT id FROM users WHERE role = 'admin' AND is_active = 1 ${admins.length ? "AND email IN (?)" : ""} ORDER BY id LIMIT 1`,
    admins.length ? [admins] : [],
  );
  if (!actors[0]) throw new Error("No active admin user.");
  const actor = Number(actors[0].id);

  const [regs] = await pool().query<RowDataPacket[]>("SELECT rera_id, developer_id FROM rera_registrations WHERE developer_id IS NOT NULL");
  const devByRera = new Map(regs.map((r) => [String(r.rera_id), Number(r.developer_id)]));

  for (const s of SEED_SITES) {
    const host = siteHost(s.url);
    // Evidence: RERA IDs on the site's own pages → promoters.
    const evidence = new Map<number, string[]>();
    const dir = path.join(SITE_CACHE_DIR, host);
    if (existsSync(dir)) {
      for (const f of readdirSync(dir)) {
        const c = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as { reraIds?: string[] };
        for (const id of c.reraIds ?? []) {
          const d = devByRera.get(id);
          if (d) evidence.set(d, [...new Set([...(evidence.get(d) ?? []), id])]);
        }
      }
    }
    const ids = [...new Set([...evidence.keys(), ...(BRAND_ENTITIES[host] ?? [])])];
    const sample = [...evidence.values()].flat().slice(0, 4).join(", ");
    const ev =
      `Owner confirmed 2026-11-17 as the official ${s.label} website (geoverify seed list). ` +
      (evidence.size ? `Matching: the site's own pages show MahaRERA IDs of ${evidence.size} linked promoter(s) (e.g. ${sample}); ` : "Matching: no RERA ID seen on the site yet; ") +
      `brand-named promoter entities linked by exact legal name.`;
    console.log(`\n# ${host}: ${ids.length} promoter(s) [${evidence.size} by RERA evidence]${UNSURE[host] ? `\n  NOT linked (unsure): ${UNSURE[host]}` : ""}`);
    if (dry) continue;
    const [[existing]] = await pool().query<RowDataPacket[]>("SELECT id FROM developer_sites WHERE host = ?", [host]);
    const siteId = existing ? Number(existing.id) : await addSite({ url: s.url, label: s.label, evidence: ev }, actor);
    for (const d of ids) {
      try {
        await linkDeveloper(siteId, String(d), actor);
      } catch {
        /* already linked */
      }
    }
    const r = await checkSiteRobots(siteId, actor);
    console.log(`  site #${siteId}; robots: ${r.allowed ? "allowed" : "DISALLOWED"} — ${r.note}`);
  }
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => pool().end());
